"""Talk to Jarvis by voice on a Mac.

Microphone and speakers go through a browser tab on localhost (SmallWebRTC),
which also cancels the echo of Jarvis's own voice. Speech is transcribed on
the Mac (MLX Whisper), sent to Jarvis on this Mac (the wrapper), and Jarvis's answer is
read aloud with AivisSpeech (or macOS's ``say`` while AivisSpeech is not running).

    uv run bot.py            # then open http://localhost:7860/client

See README.md for setup.
"""

import os

from dotenv import load_dotenv
from loguru import logger
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.runner.types import RunnerArguments
from pipecat.runner.utils import create_transport
from pipecat.services.llm_service import LLMService
from pipecat.services.stt_service import STTService
from pipecat.services.tts_service import TTSService
from pipecat.transcriptions.language import Language
from pipecat.transports.base_transport import BaseTransport, TransportParams
from pipecat.utils.text.transforms.strip_markdown import strip_markdown
from pipecat.workers.runner import WorkerRunner

from jarvis_voice.aivis_tts import DEFAULT_URL, AivisSpeechTTSService, voice_speed
from jarvis_voice.brains import EchoLLMService, JarvisLLMService
from jarvis_voice.quiet import QuietGate
from jarvis_voice.say_tts import MacSayTTSService, Say, say_rate

load_dotenv(override=True)


def make_stt() -> STTService:
    # Imported here: mlx-whisper only installs on Apple Silicon Macs.
    from pipecat.services.whisper.stt import MLXModel, WhisperSTTServiceMLX

    return WhisperSTTServiceMLX(
        settings=WhisperSTTServiceMLX.Settings(
            model=os.getenv("WHISPER_MODEL", MLXModel.LARGE_V3_TURBO.value),
            language=Language.JA,
        )
    )


def make_brain() -> LLMService:
    brain = os.getenv("VOICE_BRAIN", "jarvis")
    if brain == "echo":
        return EchoLLMService()
    if brain == "jarvis":
        return JarvisLLMService(
            base_url=os.getenv("JARVIS_URL", "http://127.0.0.1:8790"),
            conversation=os.getenv("JARVIS_CONVERSATION", "main"),
        )
    raise ValueError(f"VOICE_BRAIN must be 'jarvis' or 'echo', not {brain!r}")


def make_tts() -> TTSService:
    # Checked here so a speed out of range is refused with either engine.
    speed = voice_speed(os.getenv("VOICE_SPEED"))
    voice = os.getenv("SAY_VOICE") or None
    # say talks at about the same speed as AivisSpeech unless SAY_RATE says otherwise.
    rate = int(os.environ["SAY_RATE"]) if os.getenv("SAY_RATE") else say_rate(speed)
    # Markdown in Jarvis's answers would otherwise be read out as symbols.
    transforms = [("*", strip_markdown)]
    engine = os.getenv("TTS_ENGINE", "aivis")
    if engine == "aivis":
        return AivisSpeechTTSService(
            base_url=os.getenv("AIVIS_URL") or DEFAULT_URL,
            speaker=os.getenv("AIVIS_SPEAKER") or None,
            speed=speed,
            fallback=Say(voice=voice, rate=rate),
            text_transforms=transforms,
        )
    if engine == "say":
        return MacSayTTSService(voice=voice, rate=rate, text_transforms=transforms)
    raise ValueError(f"TTS_ENGINE must be 'aivis' or 'say', not {engine!r}")


async def run_bot(transport: BaseTransport, runner_args: RunnerArguments) -> None:
    stt = make_stt()
    quiet = QuietGate()
    brain = make_brain()
    tts = make_tts()

    # Pipecat's context is only used to hand the newest user turn to the brain;
    # Jarvis keeps the conversation itself.
    context = LLMContext()
    user_aggregator, assistant_aggregator = LLMContextAggregatorPair(
        context,
        user_params=LLMUserAggregatorParams(
            # Speech starts a turn (and interrupts Jarvis); Smart Turn v3 decides when it ends.
            vad_analyzer=SileroVADAnalyzer(),
            # A turn whose words the quiet gate held back must not get an answer,
            # even when it interrupted Jarvis.
            empty_user_turn=None,
        ),
    )

    pipeline = Pipeline(
        [
            transport.input(),
            stt,
            quiet,
            user_aggregator,
            brain,
            tts,
            transport.output(),
            assistant_aggregator,
        ]
    )

    worker = PipelineWorker(pipeline, params=PipelineParams(enable_metrics=True))
    runner = WorkerRunner(handle_sigint=runner_args.handle_sigint)
    await runner.add_workers(worker)

    @transport.event_handler("on_client_connected")
    async def on_client_connected(transport, client):
        logger.info("Listening. Say 黙って to quiet Jarvis, and call its name to bring it back.")

    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(transport, client):
        await runner.cancel()

    await runner.run()


async def bot(runner_args: RunnerArguments):
    transport = await create_transport(
        runner_args,
        {"webrtc": lambda: TransportParams(audio_in_enabled=True, audio_out_enabled=True)},
    )
    await run_bot(transport, runner_args)


if __name__ == "__main__":
    from pipecat.runner.run import main

    main()
