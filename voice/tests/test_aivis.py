import asyncio
import sys
from pathlib import Path

import pytest
from aiohttp.test_utils import TestServer, unused_port
from pipecat.frames.frames import ErrorFrame, TTSAudioRawFrame, TTSSpeakFrame
from pipecat.tests.utils import run_test

from jarvis_voice.aivis_tts import AivisError, AivisSpeechTTSService, Style, pick_style, voice_speed
from jarvis_voice.say_tts import Say, say_rate

from .fake_aivis import FakeAivis

STYLES = [Style("まい", "ノーマル", 1), Style("まい", "上機嫌", 2), Style("花音", "ノーマル", 3)]


def test_the_first_voice_is_the_default():
    assert pick_style(STYLES, None) == STYLES[0]
    assert pick_style(STYLES, "  ") == STYLES[0]


@pytest.mark.parametrize(
    ("wanted", "expected"),
    [("2", STYLES[1]), ("花音", STYLES[2]), ("まい/上機嫌", STYLES[1]), ("まい", STYLES[0])],
)
def test_a_voice_is_picked_by_id_speaker_or_style(wanted, expected):
    assert pick_style(STYLES, wanted) == expected


def test_an_unknown_voice_lists_the_installed_ones():
    with pytest.raises(AivisError, match="花音/ノーマル"):
        pick_style(STYLES, "ずんだもん")


def fake_say(tmp_path: Path, fail: bool = False) -> tuple[Say, Path]:
    """A ``say`` that writes a short WAV and records the text it was given."""
    heard = tmp_path / "heard.txt"
    script = tmp_path / "say"
    script.write_text(
        f"""#!{sys.executable}
import sys, wave
if {fail!r}:
    sys.exit("no voice")
args = sys.argv[1:]
text = sys.stdin.read()
open({str(heard)!r}, "w").write(text)
with wave.open(args[args.index("-o") + 1], "wb") as audio:
    audio.setnchannels(1)
    audio.setsampwidth(2)
    audio.setframerate(16000)
    audio.writeframes(b"\\x00\\x00" * 4000)
"""
    )
    script.chmod(0o755)
    return Say(command=str(script)), heard


async def speak(service: AivisSpeechTTSService, text: str):
    down, up = await run_test(service, frames_to_send=[TTSSpeakFrame(text)])
    return down + up


async def with_fake(fake: FakeAivis, body):
    server = TestServer(fake.app())
    await server.start_server()
    try:
        return await body(str(server.make_url("")))
    finally:
        await server.close()


def audio_of(frames) -> list[TTSAudioRawFrame]:
    return [frame for frame in frames if isinstance(frame, TTSAudioRawFrame)]


def test_aivisspeech_reads_the_sentence_with_the_chosen_voice(tmp_path):
    fake = FakeAivis()
    say, heard = fake_say(tmp_path)

    async def body(url):
        service = AivisSpeechTTSService(base_url=url, speaker="花音", speed=1.2, fallback=say)
        return await speak(service, "こんにちは。")

    down = asyncio.run(with_fake(fake, body))
    assert audio_of(down)
    assert fake.spoken == [("こんにちは。", 1325133120, 1.2)]
    assert not heard.exists()


def test_say_reads_the_sentence_while_aivisspeech_is_not_running(tmp_path):
    say, heard = fake_say(tmp_path)
    service = AivisSpeechTTSService(base_url=f"http://127.0.0.1:{unused_port()}", fallback=say)

    down = asyncio.run(speak(service, "こんにちは。"))
    assert audio_of(down)
    assert heard.read_text() == "こんにちは。"


def test_say_reads_the_sentence_when_the_voice_is_not_installed(tmp_path):
    fake = FakeAivis()
    say, heard = fake_say(tmp_path)

    async def body(url):
        return await speak(AivisSpeechTTSService(base_url=url, speaker="ずんだもん", fallback=say), "こんにちは。")

    down = asyncio.run(with_fake(fake, body))
    assert audio_of(down)
    assert fake.spoken == []
    assert heard.read_text() == "こんにちは。"


@pytest.mark.parametrize("path", ["/speakers", "/audio_query"])
def test_say_reads_the_sentence_when_something_else_answers_on_the_port(tmp_path, path):
    fake = FakeAivis(html_on=path)
    say, heard = fake_say(tmp_path)

    async def body(url):
        return await speak(AivisSpeechTTSService(base_url=url, fallback=say), "こんにちは。")

    down = asyncio.run(with_fake(fake, body))
    assert audio_of(down)
    assert fake.spoken == []
    assert heard.read_text() == "こんにちは。"


def test_an_error_is_reported_when_neither_voice_works(tmp_path):
    say, _ = fake_say(tmp_path, fail=True)
    service = AivisSpeechTTSService(base_url=f"http://127.0.0.1:{unused_port()}", fallback=say)

    down = asyncio.run(speak(service, "こんにちは。"))
    assert not audio_of(down)
    assert any(isinstance(frame, ErrorFrame) for frame in down)


def test_a_speed_outside_aivisspeechs_range_is_refused():
    with pytest.raises(ValueError, match="between 0.5 and 2.0"):
        AivisSpeechTTSService(speed=3)


@pytest.mark.parametrize(("value", "expected"), [(None, 1.2), ("", 1.2), ("0.5", 0.5), ("2.0", 2.0), ("1", 1.0)])
def test_voice_speed_reads_the_setting(value, expected):
    assert voice_speed(value) == expected


@pytest.mark.parametrize("value", ["0.4", "3"])
def test_voice_speed_refuses_a_speed_out_of_range(value):
    with pytest.raises(ValueError, match="between 0.5 and 2.0"):
        voice_speed(value)


def test_say_follows_the_same_speed():
    assert say_rate(1.0) == 175
    assert say_rate(1.2) == 210
