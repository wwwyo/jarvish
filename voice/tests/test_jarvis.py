import asyncio

import aiohttp
import pytest
from aiohttp.test_utils import TestServer
from pipecat.frames.frames import (
    InterruptionFrame,
    LLMContextFrame,
    LLMFullResponseEndFrame,
    LLMFullResponseStartFrame,
    LLMTextFrame,
)
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.tests.utils import SleepFrame, run_test

from jarvis_voice.brains import ANSWER_FAILED, UNREACHABLE, EchoLLMService, JarvisLLMService, last_user_text
from jarvis_voice.jarvis_client import JarvisAnswerFailed, JarvisClient, text_deltas

from .fake_jarvis import FakeJarvis


async def with_fake(fake: FakeJarvis, body):
    server = TestServer(fake.app())
    await server.start_server()
    try:
        return await body(str(server.make_url("")))
    finally:
        await server.close()


def test_client_streams_only_this_answers_text():
    fake = FakeJarvis(["こんにちは", "。元気です。"])

    async def body(url):
        client = JarvisClient(url, "voice")
        try:
            return [delta async for delta in client.ask("やあ")]
        finally:
            await client.close()

    assert asyncio.run(with_fake(fake, body)) == ["こんにちは", "。元気です。"]
    assert fake.received == [{"kind": "user", "body": "やあ"}]


def test_client_raises_when_the_answer_failed():
    fake = FakeJarvis(["途中"], outcome="failed")

    async def body(url):
        client = JarvisClient(url, "voice")
        try:
            return [delta async for delta in client.ask("やあ")]
        finally:
            await client.close()

    with pytest.raises(JarvisAnswerFailed):
        asyncio.run(with_fake(fake, body))


def test_client_aborts():
    fake = FakeJarvis([])

    async def body(url):
        client = JarvisClient(url, "voice")
        await client.abort()
        await client.close()

    asyncio.run(with_fake(fake, body))
    assert fake.aborts == 1


def test_an_abort_that_never_answers_times_out():
    fake = FakeJarvis([], abort_delay=30)

    async def body(url):
        client = JarvisClient(url, "voice", abort_timeout=aiohttp.ClientTimeout(total=0.2))
        try:
            return await asyncio.wait_for(client.abort(), timeout=5)
        finally:
            await client.close()

    assert asyncio.run(with_fake(fake, body)) is False


def test_a_reset_snapshot_can_settle_the_submission():
    reset = {
        "type": "conversation-reset",
        "snapshot": {"settlements": [{"submissionId": "s1", "outcome": "completed"}]},
    }
    assert text_deltas([reset], "s1", set()) == ([], True)


def test_last_user_text():
    context = LLMContext(
        messages=[
            {"role": "user", "content": "最初"},
            {"role": "assistant", "content": "返事"},
            {"role": "user", "content": [{"type": "text", "text": "二つ目"}]},
        ]
    )
    assert last_user_text(context) == "二つ目"


def context_saying(text: str) -> LLMContextFrame:
    return LLMContextFrame(context=LLMContext(messages=[{"role": "user", "content": text}]))


def spoken(frames) -> str:
    return "".join(f.text for f in frames if isinstance(f, LLMTextFrame))


def test_jarvis_service_speaks_jarvis_answer():
    fake = FakeJarvis(["了解", "です。"])

    async def body(url):
        down, _ = await run_test(
            JarvisLLMService(base_url=url, conversation="voice"),
            frames_to_send=[context_saying("電気を消して")],
        )
        return down

    down = asyncio.run(with_fake(fake, body))
    assert spoken(down) == "了解です。"
    response = [f for f in down if isinstance(f, (LLMFullResponseStartFrame, LLMTextFrame, LLMFullResponseEndFrame))]
    assert isinstance(response[0], LLMFullResponseStartFrame)
    assert isinstance(response[-1], LLMFullResponseEndFrame)
    assert fake.received == [{"kind": "user", "body": "電気を消して"}]


def test_barging_in_aborts_jarvis_answer():
    fake = FakeJarvis(["長い返事の"], hang=True)

    async def body(url):
        down, _ = await run_test(
            JarvisLLMService(base_url=url, conversation="voice"),
            frames_to_send=[context_saying("話して"), SleepFrame(sleep=0.3), InterruptionFrame()],
        )
        return down

    down = asyncio.run(with_fake(fake, body))
    assert spoken(down) == "長い返事の"
    assert fake.aborts == 1


def test_the_abort_lands_before_the_next_turn_is_sent():
    # A slow abort must not reach Jarvis after the next utterance, or it would stop that answer.
    fake = FakeJarvis(["はい。"], hang=True, abort_delay=0.3)

    async def body(url):
        down, _ = await run_test(
            JarvisLLMService(base_url=url, conversation="voice"),
            frames_to_send=[
                context_saying("話して"),
                SleepFrame(sleep=0.3),
                InterruptionFrame(),
                context_saying("やっぱり別の話"),
            ],
        )
        return down

    down = asyncio.run(with_fake(fake, body))
    assert fake.events == ["post", "abort", "post"]
    assert spoken(down).endswith("はい。")


def test_a_late_abort_does_not_swallow_the_next_answer():
    # Jarvis confirms the abort too late, and it stops the next answer instead; the turn is asked again.
    fake = FakeJarvis(["はい。"], hang=True, abort_delay=1.0, late_abort_hits=2)

    async def body(url):
        service = JarvisLLMService(base_url=url, conversation="voice")
        service._jarvis = JarvisClient(url, "voice", abort_timeout=aiohttp.ClientTimeout(total=0.2))
        down, _ = await run_test(
            service,
            frames_to_send=[
                context_saying("話して"),
                SleepFrame(sleep=0.3),
                InterruptionFrame(),
                context_saying("やっぱり別の話"),
            ],
        )
        return down

    down = asyncio.run(with_fake(fake, body))
    assert fake.events == ["post", "post", "abort", "post"]
    assert fake.received[-1] == {"kind": "user", "body": "やっぱり別の話"}
    assert spoken(down).endswith("はい。")
    assert ANSWER_FAILED not in spoken(down)


def test_a_late_abort_is_caught_turns_later():
    # The late abort skips a quick answer and stops the turn after it instead.
    fake = FakeJarvis(["はい。"], hang=True, abort_delay=1.0, late_abort_hits=3)

    async def body(url):
        service = JarvisLLMService(base_url=url, conversation="voice")
        service._jarvis = JarvisClient(url, "voice", abort_timeout=aiohttp.ClientTimeout(total=0.2))
        down, _ = await run_test(
            service,
            frames_to_send=[
                context_saying("話して"),
                SleepFrame(sleep=0.3),
                InterruptionFrame(),
                context_saying("二つ目"),
                context_saying("三つ目"),
            ],
        )
        return down

    down = asyncio.run(with_fake(fake, body))
    assert fake.events == ["post", "post", "post", "abort", "post"]
    assert [r["body"] for r in fake.received] == ["話して", "二つ目", "三つ目", "三つ目"]
    assert ANSWER_FAILED not in spoken(down)


def test_jarvis_service_says_when_jarvish_is_down():
    async def run():
        down, _ = await run_test(
            # Nothing listens on port 9 (discard).
            JarvisLLMService(base_url="http://127.0.0.1:9", conversation="voice"),
            frames_to_send=[context_saying("やあ")],
        )
        return down

    assert spoken(asyncio.run(run())) == UNREACHABLE


def test_jarvis_service_says_when_the_answer_failed():
    # Jarvis was reached, so "could not connect" would be wrong.
    fake = FakeJarvis(["途中"], outcome="failed")

    async def body(url):
        down, _ = await run_test(
            JarvisLLMService(base_url=url, conversation="voice"),
            frames_to_send=[context_saying("やあ")],
        )
        return down

    assert spoken(asyncio.run(with_fake(fake, body))) == "途中" + ANSWER_FAILED


def test_echo_service():
    async def run():
        down, _ = await run_test(EchoLLMService(), frames_to_send=[context_saying("テスト")])
        return down

    assert spoken(asyncio.run(run())) == "「テスト」と聞こえました。"
