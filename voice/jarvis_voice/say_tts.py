"""Text-to-speech with macOS's own ``say`` command: free and offline, but robotic.

It is the fallback when AivisSpeech is not running (see ``aivis_tts.py``), or
the only voice with ``TTS_ENGINE=say``.

Install a better voice in System Settings > Accessibility > Spoken Content >
System Voice > Manage Voices (for example Kyoko (Enhanced) or a Siri voice),
then name it in ``SAY_VOICE``. ``say -v '?'`` lists the installed voices.
"""

import asyncio
import tempfile
from collections.abc import AsyncGenerator
from pathlib import Path

from pipecat.frames.frames import ErrorFrame, Frame
from pipecat.services.settings import TTSSettings
from pipecat.services.tts_service import TTSService

from jarvis_voice.audio import wav_frames

# say's own default rate, in words per minute.
DEFAULT_RATE = 175


def say_rate(speed: float) -> int:
    """The ``say`` rate that talks about ``speed`` times as fast as its default."""
    return round(DEFAULT_RATE * speed)


class SayError(Exception):
    """``say`` could not synthesize the text."""


class Say:
    """Synthesizes text into a WAV file with ``say``."""

    def __init__(self, *, voice: str | None = None, rate: int | None = None, command: str = "say"):
        self._voice = voice
        self._rate = rate
        self._command = command

    async def wav(self, text: str, sample_rate: int) -> bytes:
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "say.wav"
            command = [self._command, "-o", str(out), "--file-format=WAVE", f"--data-format=LEI16@{sample_rate}"]
            if self._voice:
                command += ["-v", self._voice]
            if self._rate:
                command += ["-r", str(self._rate)]
            # The text goes in on stdin ("-f -"), so nothing in it is read as an option.
            try:
                process = await asyncio.create_subprocess_exec(
                    *command,
                    "-f",
                    "-",
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.DEVNULL,
                    stderr=asyncio.subprocess.PIPE,
                )
            except OSError as error:
                raise SayError(f"could not run {self._command}: {error}") from error
            try:
                _, stderr = await process.communicate(text.encode())
            except asyncio.CancelledError:
                process.kill()
                raise
            if process.returncode != 0:
                raise SayError(stderr.decode(errors="replace").strip())
            return out.read_bytes()


class MacSayTTSService(TTSService):
    """Synthesizes each sentence with ``say``, then streams it out."""

    def __init__(self, *, voice: str | None = None, rate: int | None = None, **kwargs):
        super().__init__(
            push_start_frame=True,
            push_stop_frames=True,
            settings=TTSSettings(model=None, voice=voice, language=None),
            **kwargs,
        )
        self._say = Say(voice=voice, rate=rate)

    def can_generate_metrics(self) -> bool:
        return True

    async def run_tts(self, text: str, context_id: str) -> AsyncGenerator[Frame, None]:
        text = text.strip()
        if not text:
            return
        await self.start_tts_usage_metrics(text)
        try:
            wav = await self._say.wav(text, self.sample_rate)
        except SayError as error:
            yield ErrorFrame(error=f"say failed: {error}")
            return
        await self.stop_ttfb_metrics()
        for frame in wav_frames(wav, context_id):
            yield frame
