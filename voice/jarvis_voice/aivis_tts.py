"""Text-to-speech with AivisSpeech: natural Japanese voices, synthesized on the Mac.

AivisSpeech Engine serves a VOICEVOX-compatible HTTP API, at
http://127.0.0.1:10101 by default. Each sentence goes through ``/audio_query``
and then ``/synthesis``. When the engine is not running, the sentence is read
with ``say`` instead, and AivisSpeech is tried again for the next one.

``AIVIS_SPEAKER`` picks the voice: a style id, a speaker name, or
``speaker/style``. Empty uses the first installed voice. ``VOICE_SPEED`` sets
how fast it talks (the engine's ``speedScale``). List the voices with:

    uv run python -m jarvis_voice.aivis_tts
"""

import asyncio
import json
import os
from collections.abc import AsyncGenerator
from dataclasses import dataclass

import aiohttp
from loguru import logger
from pipecat.frames.frames import ErrorFrame, Frame, StartFrame
from pipecat.services.settings import TTSSettings
from pipecat.services.tts_service import TTSService

from jarvis_voice.audio import wav_frames
from jarvis_voice.say_tts import Say, SayError

DEFAULT_URL = "http://127.0.0.1:10101"
# Connecting fails at once when the engine is not running. Synthesis can take
# a while the first time a voice model is loaded.
TIMEOUT = aiohttp.ClientTimeout(total=60, sock_connect=2)
# AivisSpeech's own range for speedScale.
MIN_SPEED, MAX_SPEED = 0.5, 2.0
DEFAULT_SPEED = 1.2


def voice_speed(value: str | None) -> float:
    """``VOICE_SPEED`` as a number, for either engine. Empty means 1.2."""
    speed = float(value) if value and value.strip() else DEFAULT_SPEED
    if not MIN_SPEED <= speed <= MAX_SPEED:
        raise ValueError(f"VOICE_SPEED must be between {MIN_SPEED} and {MAX_SPEED}, not {speed}")
    return speed


class AivisError(Exception):
    """AivisSpeech could not read the text aloud."""


class AivisUnreachable(AivisError):
    """AivisSpeech Engine is not running, or did not answer in time."""


@dataclass(frozen=True)
class Style:
    speaker: str
    style: str
    id: int

    @property
    def label(self) -> str:
        return f"{self.speaker}/{self.style}"


class AivisSpeech:
    """A small client for the AivisSpeech Engine HTTP API."""

    def __init__(self, base_url: str = DEFAULT_URL, timeout: aiohttp.ClientTimeout = TIMEOUT):
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout
        self._session: aiohttp.ClientSession | None = None

    @property
    def base_url(self) -> str:
        return self._base_url

    async def _request(self, method: str, path: str, **kwargs) -> bytes:
        if self._session is None:
            self._session = aiohttp.ClientSession(timeout=self._timeout)
        try:
            async with self._session.request(method, f"{self._base_url}{path}", **kwargs) as response:
                body = await response.read()
        except (aiohttp.ClientConnectionError, TimeoutError) as error:
            raise AivisUnreachable(str(error) or type(error).__name__) from error
        except aiohttp.ClientError as error:
            raise AivisError(str(error)) from error
        if response.status != 200:
            raise AivisError(f"{path} answered {response.status}: {body.decode(errors='replace')[:200]}")
        return body

    async def _json(self, method: str, path: str, **kwargs):
        body = await self._request(method, path, **kwargs)
        try:
            return json.loads(body)
        except ValueError as error:
            raise AivisError(f"{path} did not answer with JSON: {body.decode(errors='replace')[:200]}") from error

    async def styles(self) -> list[Style]:
        """Every installed voice style, in the engine's order."""
        speakers = await self._json("GET", "/speakers")
        try:
            return [
                Style(str(speaker["name"]), str(style["name"]), int(style["id"]))
                for speaker in speakers
                for style in speaker["styles"]
            ]
        except (KeyError, TypeError, ValueError) as error:
            raise AivisError(f"/speakers answered an unexpected shape: {error!r}") from error

    async def wav(self, text: str, style_id: int, speed: float = 1.0) -> bytes:
        query = await self._json("POST", "/audio_query", params={"text": text, "speaker": style_id})
        if not isinstance(query, dict):
            raise AivisError("/audio_query did not answer with a query object")
        # Only the speed is changed: AivisSpeech warns that other edits to the query can sound wrong.
        query["speedScale"] = speed
        return await self._request("POST", "/synthesis", params={"speaker": style_id}, json=query)

    async def close(self) -> None:
        if self._session is not None:
            await self._session.close()
            self._session = None


def pick_style(styles: list[Style], wanted: str | None) -> Style:
    """The style ``AIVIS_SPEAKER`` names: a style id, a speaker, or speaker/style."""
    if not styles:
        raise AivisError("no voices are installed in AivisSpeech")
    wanted = (wanted or "").strip()
    if not wanted:
        return styles[0]
    for style in styles:
        if wanted in (str(style.id), style.label):
            return style
    for style in styles:
        if wanted == style.speaker:
            return style
    installed = ", ".join(f"{style.label} ({style.id})" for style in styles)
    raise AivisError(f"no AivisSpeech voice called {wanted!r}. Installed: {installed}")


class AivisSpeechTTSService(TTSService):
    """Reads each sentence with AivisSpeech, or with ``say`` while AivisSpeech is unavailable."""

    def __init__(
        self,
        *,
        base_url: str = DEFAULT_URL,
        speaker: str | None = None,
        speed: float = 1.0,
        fallback: Say | None = None,
        timeout: aiohttp.ClientTimeout = TIMEOUT,
        **kwargs,
    ):
        if not MIN_SPEED <= speed <= MAX_SPEED:
            raise ValueError(f"AivisSpeech's speed must be between {MIN_SPEED} and {MAX_SPEED}, not {speed}")
        super().__init__(
            push_start_frame=True,
            push_stop_frames=True,
            settings=TTSSettings(model=None, voice=speaker, language=None),
            **kwargs,
        )
        self._aivis = AivisSpeech(base_url, timeout)
        self._speaker = speaker
        self._speed = speed
        self._say = fallback or Say()
        self._style: Style | None = None
        # The last problem logged, so a stopped engine is reported once, not per sentence.
        self._problem: str | None = None

    def can_generate_metrics(self) -> bool:
        return True

    async def start(self, frame: StartFrame):
        await super().start(frame)
        try:
            await self._ensure_style()
        except AivisError as error:
            self._report(error)

    async def _ensure_style(self) -> Style:
        if self._style is None:
            self._style = pick_style(await self._aivis.styles(), self._speaker)
            logger.info(f"Speaking with AivisSpeech voice {self._style.label} ({self._style.id})")
        return self._style

    def _report(self, error: AivisError) -> None:
        problem = str(error)
        if problem != self._problem:
            logger.warning(f"AivisSpeech at {self._aivis.base_url} is unavailable ({problem}); reading with say")
            self._problem = problem

    async def _aivis_wav(self, text: str) -> bytes:
        style = await self._ensure_style()
        try:
            return await self._aivis.wav(text, style.id, self._speed)
        except AivisError:
            # The engine may have restarted with other voices; look the voice up again next time.
            self._style = None
            raise

    async def run_tts(self, text: str, context_id: str) -> AsyncGenerator[Frame, None]:
        text = text.strip()
        if not text:
            return
        await self.start_tts_usage_metrics(text)
        try:
            wav = await self._aivis_wav(text)
        except AivisError as error:
            self._report(error)
            try:
                wav = await self._say.wav(text, self.sample_rate)
            except SayError as say_error:
                yield ErrorFrame(error=f"AivisSpeech and say both failed: {error}; {say_error}")
                return
        else:
            if self._problem is not None:
                logger.info("AivisSpeech is back")
                self._problem = None
        await self.stop_ttfb_metrics()
        for frame in wav_frames(wav, context_id):
            yield frame

    async def cleanup(self):
        await super().cleanup()
        await self._aivis.close()


async def _list_styles(base_url: str) -> None:
    aivis = AivisSpeech(base_url)
    try:
        for style in await aivis.styles():
            print(f"{style.id}\t{style.label}")
    finally:
        await aivis.close()


if __name__ == "__main__":
    from dotenv import load_dotenv

    load_dotenv(override=True)
    asyncio.run(_list_styles(os.getenv("AIVIS_URL") or DEFAULT_URL))
