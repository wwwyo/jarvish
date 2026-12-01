import asyncio

import pytest
from pipecat.frames.frames import TranscriptionFrame
from pipecat.processors.frameworks.rtvi import RTVIServerMessageFrame
from pipecat.tests.utils import run_test

from jarvis_voice.quiet import Heard, QuietGate, QuietState, normalize


def said(text: str) -> TranscriptionFrame:
    return TranscriptionFrame(text=text, user_id="owner", timestamp="")


def test_normalize_drops_punctuation_and_folds_width():
    assert normalize("ジャービス、黙って。") == "ジャービス黙って"
    assert normalize("ＪＡＲＶＩＳ!") == "jarvis"


@pytest.mark.parametrize("text", ["黙って", "黙って。", "だまって!", "ちょっと静かにして", "ジャービス、黙って"])
def test_stop_phrases_make_it_quiet(text):
    state = QuietState()
    assert state.hear(text) is Heard.QUIET
    assert state.quiet


def test_a_stop_word_inside_a_long_sentence_does_not_count():
    state = QuietState()
    assert state.hear("昨日の会議で黙っていたら意見がないと思われてしまった") is Heard.PASS
    assert not state.quiet


def test_quiet_ignores_self_talk_until_called():
    state = QuietState(quiet=True)
    assert state.hear("あれどこに置いたっけ") is Heard.IGNORE
    assert state.quiet
    assert state.hear("ジャービス、今日の予定は?") is Heard.WAKE
    assert not state.quiet
    assert state.hear("ありがとう") is Heard.PASS


def test_the_english_name_also_wakes_it():
    state = QuietState(quiet=True)
    assert state.hear("Jarvis") is Heard.WAKE


def test_gate_holds_back_what_jarvis_should_not_answer():
    async def run():
        down, _ = await run_test(
            QuietGate(),
            frames_to_send=[said("こんにちは"), said("黙って"), said("独り言"), said("ジャービス")],
            expected_down_frames=[
                TranscriptionFrame,
                RTVIServerMessageFrame,
                RTVIServerMessageFrame,
                TranscriptionFrame,
            ],
        )
        return down

    down = asyncio.run(run())
    assert [f.text for f in down if isinstance(f, TranscriptionFrame)] == ["こんにちは", "ジャービス"]
    assert [f.data["quiet"] for f in down if isinstance(f, RTVIServerMessageFrame)] == [True, False]
