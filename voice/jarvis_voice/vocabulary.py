"""The words Jarvis should hear right, kept in the wrapper (``GET /vocabulary``) and edited by asking Jarvis.

Each word has its right spelling and a list of the other ways it comes out: readings, other spellings and
mishearings alike (ふどき, フドキ, 不動機). They are fixed where the words come in. Whisper gets the words as its
initial prompt, so it is likelier to write "風土記" at all; then each transcript gets the word wherever it has one
of the other ways (a reading in hiragana counts in katakana too). The voice reads a word by the first of them in
kana.
The list is read again at most every ``ttl`` seconds, before a transcription, so a word Jarvis just added counts
from the next few sentences.
"""

import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import aiohttp
from loguru import logger

from jarvis_voice.jarvis_client import default_token_path

FETCH_TIMEOUT = aiohttp.ClientTimeout(total=3)
# Whisper keeps about 220 tokens of prompt; Japanese words take a token or more per character.
MAX_HINT_CHARS = 200


KANA = re.compile(r"^[\u3041-\u3096\u30a1-\u30fa\u30fc]+$")


@dataclass(frozen=True)
class Word:
    word: str
    readings: tuple[str, ...] = ()

    @property
    def spoken(self) -> str | None:
        """How the voice reads the word: the first of its readings in kana, if any."""
        return next((r for r in self.readings if KANA.match(r)), None)


def katakana(text: str) -> str:
    """Hiragana turned into katakana; everything else as it is."""
    return "".join(chr(ord(c) + 0x60) if "ぁ" <= c <= "ゖ" else c for c in text)


def corrected(text: str, words: list[Word]) -> str:
    """``text`` with the word written wherever one of its readings stands, longest first."""
    swaps: dict[str, str] = {}
    for entry in words:
        for spelling in [s for reading in entry.readings for s in (reading, katakana(reading))]:
            if spelling and spelling != entry.word:
                swaps.setdefault(spelling, entry.word)
    if not swaps:
        return text
    # One pass over the text, so a word put in is never matched again.
    out, i = [], 0
    ordered = sorted(swaps, key=len, reverse=True)
    while i < len(text):
        for spelling in ordered:
            if text.startswith(spelling, i):
                out.append(swaps[spelling])
                i += len(spelling)
                break
        else:
            out.append(text[i])
            i += 1
    return "".join(out)


def whisper_hint(words: list[Word]) -> str | None:
    """The initial prompt for Whisper: the words, in the order they were added, cut to fit."""
    hint = ""
    for entry in words:
        nxt = f"{hint}、{entry.word}" if hint else entry.word
        if len(nxt) + 1 > MAX_HINT_CHARS:
            break
        hint = nxt
    return f"{hint}。" if hint else None


def read_aloud(text: str, words: list[Word]) -> str:
    """``text`` with each word that has a kana reading replaced by it, longest first, for the voice only."""
    for entry in sorted((w for w in words if w.spoken), key=lambda w: len(w.word), reverse=True):
        text = text.replace(entry.word, entry.spoken or entry.word)
    return text


def transcript_transform(vocabulary: "Vocabulary"):
    """An STT text transform that writes the vocabulary's words into each transcript."""

    async def transform(text: str, _text_type: Any) -> str:
        return corrected(text, vocabulary.words)

    return transform


def spoken_transform(vocabulary: "Vocabulary"):
    """A TTS text transform that has the voice read each word with a kana reading by it."""

    async def transform(text: str, _text_type: Any) -> str:
        return read_aloud(text, vocabulary.words)

    return transform


def hinted(transcribe: Callable[..., Any], vocabulary: "Vocabulary") -> Callable[..., Any]:
    """Wraps Whisper's transcribe so each call gets the vocabulary as its initial prompt."""

    def call(*args: Any, **kwargs: Any) -> Any:
        hint = whisper_hint(vocabulary.words)
        if hint and "initial_prompt" not in kwargs:
            kwargs["initial_prompt"] = hint
        return transcribe(*args, **kwargs)

    return call


class Vocabulary:
    """The last list read from the wrapper. A wrapper that cannot be reached leaves the list as it was."""

    def __init__(
        self,
        base_url: str,
        token_path: Path | None = None,
        ttl: float = 30.0,
        clock: Callable[[], float] = time.monotonic,
        session: aiohttp.ClientSession | None = None,
    ):
        self._url = f"{base_url.rstrip('/')}/vocabulary"
        self._token_path = token_path or default_token_path()
        self._ttl = ttl
        self._clock = clock
        self._session = session
        self._read_at: float | None = None
        self._warned = False
        self.words: list[Word] = []

    async def refresh(self) -> None:
        now = self._clock()
        if self._read_at is not None and now - self._read_at < self._ttl:
            return
        self._read_at = now
        try:
            token = self._token_path.read_text().strip()
            session = self._session or aiohttp.ClientSession()
            try:
                async with session.get(
                    self._url, headers={"authorization": f"Bearer {token}"}, timeout=FETCH_TIMEOUT
                ) as response:
                    if response.status != 200:
                        raise RuntimeError(f"HTTP {response.status}")
                    body = await response.json()
            finally:
                if self._session is None:
                    await session.close()
            self.words = [
                Word(str(item["word"]), tuple(str(r) for r in item.get("readings") or [] if r))
                for item in body.get("words", [])
                if isinstance(item, dict) and item.get("word")
            ]
            self._warned = False
        except Exception as e:
            if not self._warned:
                logger.warning(f"Could not read the vocabulary from {self._url}; keeping the last one: {e!r}")
                self._warned = True
