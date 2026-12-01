"""Text-to-speech with macOS's own ``say`` command: free, offline, and good at Japanese.

Install a better voice in System Settings > Accessibility > Spoken Content >
System Voice > Manage Voices (for example Kyoko (Enhanced) or a Siri voice),
then name it in ``SAY_VOICE``. ``say -v '?'`` lists the installed voices.
"""

import asyncio
import tempfile
import wave
from collections.abc import AsyncGenerator
from pathlib import Path

from pipecat.frames.frames import ErrorFrame, Frame, TTSAudioRawFrame
from pipecat.services.tts_service import TTSService

# About 40 ms of 16-bit mono audio at 24 kHz per frame, so an interruption
# cuts playback quickly.
CHUNK_BYTES = 1920


class MacSayTTSService(TTSService):
    """Synthesizes each sentence with ``say`` into a WAV file, then streams it out."""

    def __init__(self, *, voice: str | None = None, rate: int | None = None, **kwargs):
        super().__init__(push_start_frame=True, push_stop_frames=True, **kwargs)
        self._voice = voice
        self._rate = rate

    def can_generate_metrics(self) -> bool:
        return True

    async def run_tts(self, text: str, context_id: str) -> AsyncGenerator[Frame, None]:
        text = text.strip()
        if not text:
            return
        await self.start_tts_usage_metrics(text)
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "say.wav"
            command = ["say", "-o", str(out), "--file-format=WAVE", f"--data-format=LEI16@{self.sample_rate}"]
            if self._voice:
                command += ["-v", self._voice]
            if self._rate:
                command += ["-r", str(self._rate)]
            # The text goes in on stdin ("-f -"), so nothing in it is read as an option.
            process = await asyncio.create_subprocess_exec(
                *command,
                "-f",
                "-",
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.PIPE,
            )
            try:
                _, stderr = await process.communicate(text.encode())
            except asyncio.CancelledError:
                process.kill()
                raise
            if process.returncode != 0:
                yield ErrorFrame(error=f"say failed: {stderr.decode(errors='replace').strip()}")
                return
            with wave.open(str(out), "rb") as audio:
                rate, channels = audio.getframerate(), audio.getnchannels()
                pcm = audio.readframes(audio.getnframes())

        await self.stop_ttfb_metrics()
        for start in range(0, len(pcm), CHUNK_BYTES):
            yield TTSAudioRawFrame(
                audio=pcm[start : start + CHUNK_BYTES],
                sample_rate=rate,
                num_channels=channels,
                context_id=context_id,
            )
