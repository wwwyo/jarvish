"""Quiet mode: "黙って" silences Jarvis, and calling its name brings it back.

The decision is a plain rule on the transcript for now. A model that judges
whether speech is meant for Jarvis can replace ``QuietState.hear`` later
without touching the pipeline.
"""

import re
import unicodedata
from dataclasses import dataclass, field
from enum import Enum

from loguru import logger
from pipecat.frames.frames import Frame, TranscriptionFrame
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.processors.frameworks.rtvi import RTVIServerMessageFrame

# Short utterances that ask Jarvis to stop talking. Whisper writes them in
# kanji or kana, sometimes with punctuation, so they are matched after
# normalize().
STOP_PHRASES = ("黙って", "だまって", "静かに", "しずかに", "うるさい", "ストップ", "shutup", "bequiet")

# Names that count as speaking to Jarvis while it is quiet.
WAKE_NAMES = ("ジャービス", "ジャーヴィス", "じゃーびす", "jarvis")

# A stop phrase only counts in a short utterance, so "黙ってたら怒られた"
# inside a longer sentence does not silence Jarvis.
MAX_STOP_LENGTH = 12


class Heard(Enum):
    """What to do with one finished utterance."""

    PASS = "pass"  # send it to Jarvis
    QUIET = "quiet"  # became quiet; do not send
    WAKE = "wake"  # was quiet, was called; send it to Jarvis
    IGNORE = "ignore"  # quiet and not called; do not send


def normalize(text: str) -> str:
    """Fold width and case, and drop spaces and punctuation."""
    folded = unicodedata.normalize("NFKC", text).lower()
    return re.sub(r"[\s\W_]+", "", folded)


@dataclass
class QuietState:
    """Whether Jarvis may speak, decided one utterance at a time."""

    quiet: bool = False
    stop_phrases: tuple[str, ...] = STOP_PHRASES
    wake_names: tuple[str, ...] = WAKE_NAMES
    _stops: tuple[str, ...] = field(init=False, repr=False)
    _names: tuple[str, ...] = field(init=False, repr=False)

    def __post_init__(self):
        self._stops = tuple(normalize(p) for p in self.stop_phrases)
        self._names = tuple(normalize(n) for n in self.wake_names)

    def is_stop(self, text: str) -> bool:
        said = normalize(text)
        return 0 < len(said) <= MAX_STOP_LENGTH and any(p in said for p in self._stops)

    def is_called(self, text: str) -> bool:
        said = normalize(text)
        return any(n in said for n in self._names)

    def hear(self, text: str) -> Heard:
        # "ジャービス、黙って" silences it: the stop phrase wins over the name.
        if self.is_stop(text):
            self.quiet = True
            return Heard.QUIET
        if not self.quiet:
            return Heard.PASS
        if self.is_called(text):
            self.quiet = False
            return Heard.WAKE
        return Heard.IGNORE


class QuietGate(FrameProcessor):
    """Sits between STT and the user aggregator and holds back what Jarvis should not answer.

    Barge-in itself is Pipecat's: speech while Jarvis talks interrupts it. This
    gate decides what reaches Jarvis afterwards, and tells the browser when the
    mode changes (an RTVI server message ``{"type": "jarvis-quiet", "quiet": bool}``).
    """

    def __init__(self, state: QuietState | None = None, **kwargs):
        super().__init__(**kwargs)
        self.state = state or QuietState()

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)

        if not isinstance(frame, TranscriptionFrame):
            await self.push_frame(frame, direction)
            return

        heard = self.state.hear(frame.text)
        if heard is Heard.QUIET:
            logger.info(f"Quiet mode on: {frame.text!r}")
            await self._announce()
        elif heard is Heard.WAKE:
            logger.info(f"Quiet mode off, called: {frame.text!r}")
            await self._announce()
            await self.push_frame(frame, direction)
        elif heard is Heard.IGNORE:
            logger.info(f"Quiet, not sent to Jarvis: {frame.text!r}")
        else:
            await self.push_frame(frame, direction)

    async def _announce(self):
        await self.push_frame(RTVIServerMessageFrame(data={"type": "jarvis-quiet", "quiet": self.state.quiet}))
