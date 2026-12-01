"""Shared helpers for turning a synthesized WAV file into Pipecat audio frames."""

import io
import wave
from collections.abc import Iterator

from pipecat.frames.frames import TTSAudioRawFrame

# About 40 ms of 16-bit mono audio at 24 kHz per frame, so an interruption
# cuts playback quickly.
CHUNK_BYTES = 1920


def wav_frames(wav: bytes, context_id: str) -> Iterator[TTSAudioRawFrame]:
    """Split a 16-bit PCM WAV file into small frames at its own sample rate.

    Pipecat's TTS service resamples them to the pipeline's rate as they play.
    """
    with wave.open(io.BytesIO(wav), "rb") as audio:
        rate, channels = audio.getframerate(), audio.getnchannels()
        pcm = audio.readframes(audio.getnframes())
    for start in range(0, len(pcm), CHUNK_BYTES):
        yield TTSAudioRawFrame(
            audio=pcm[start : start + CHUNK_BYTES],
            sample_rate=rate,
            num_channels=channels,
            context_id=context_id,
        )
