"""What answers the owner: Jarvis itself, or an echo for testing audio alone.

Both are Pipecat LLM services, so the rest of the pipeline (turn detection,
interruptions, TTS) works as it would with any LLM. Jarvis keeps its own
history, so only the newest user turn is sent; Pipecat's context is not.
"""

import asyncio
from collections.abc import AsyncIterator
from contextlib import aclosing

from loguru import logger
from pipecat.frames.frames import Frame, LLMContextFrame, LLMFullResponseEndFrame, LLMFullResponseStartFrame
from pipecat.processors.aggregators.llm_context import LLMContext, LLMSpecificMessage
from pipecat.processors.frame_processor import FrameDirection
from pipecat.services.llm_service import LLMService
from pipecat.services.settings import LLMSettings

from .jarvis_client import JarvisAnswerFailed, JarvisClient, JarvisError

UNREACHABLE = "ジャービスにつながりませんでした。"
ANSWER_FAILED = "ジャービスの返事が途中で止まりました。"


def last_user_text(context: LLMContext) -> str:
    """The text of the newest user message in the context, or ''."""
    for message in reversed(context.get_messages()):
        if isinstance(message, LLMSpecificMessage) or message.get("role") != "user":
            continue
        content = message.get("content")
        if isinstance(content, str):
            return content.strip()
        if isinstance(content, list):
            parts = [part.get("text", "") for part in content if isinstance(part, dict) and part.get("type") == "text"]
            return " ".join(parts).strip()
        return ""
    return ""


class _TurnLLMService(LLMService):
    """An LLM service that answers the newest user turn with streamed text."""

    def __init__(self, **kwargs):
        # None marks every model setting as unsupported: the brain picks its own model.
        settings = LLMSettings(
            model=None,
            system_instruction=None,
            temperature=None,
            max_tokens=None,
            top_p=None,
            top_k=None,
            frequency_penalty=None,
            presence_penalty=None,
            seed=None,
            filter_incomplete_user_turns=None,
            user_turn_completion_config=None,
        )
        super().__init__(settings=settings, **kwargs)

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMContextFrame):
            await self._answer(frame.context)
        else:
            await self.push_frame(frame, direction)

    def answer(self, text: str) -> AsyncIterator[str]:
        raise NotImplementedError

    def interrupted(self) -> None:
        """Called when the owner barges in on an answer. Must not block."""

    async def _answer(self, context: LLMContext):
        text = last_user_text(context)
        if not text:
            return
        await self.push_frame(LLMFullResponseStartFrame())
        await self.start_processing_metrics()
        await self.start_ttfb_metrics()
        try:
            async with aclosing(self.answer(text)) as deltas:
                async for delta in deltas:
                    await self.stop_ttfb_metrics()
                    await self._push_llm_text(delta)
        except asyncio.CancelledError:
            # Pipecat cancels the turn in progress on an interruption.
            self.interrupted()
            raise
        finally:
            await self.stop_ttfb_metrics()
            await self.stop_processing_metrics()
            await self.push_frame(LLMFullResponseEndFrame())


class JarvisLLMService(_TurnLLMService):
    """Sends each user turn to Jarvis on this Mac and speaks what Jarvis says.

    When the owner barges in, Pipecat cancels the turn in progress; this also
    aborts Jarvis's answer, so it stops thinking and writing. When Jarvis asks
    something (a permission, a question), the question is spoken and the next
    words answer it; barging in then does not abort, since that would answer no.
    """

    def __init__(self, *, base_url: str, conversation: str, **kwargs):
        super().__init__(**kwargs)
        self._jarvis = JarvisClient(base_url, conversation)
        self._aborts: set[asyncio.Task] = set()
        # An abort Jarvis did not confirm may still land, and Jarvis's abort stops
        # whatever runs in the conversation, so it could stop the next answer.
        self._abort_unconfirmed = False

    async def _finish_aborts(self) -> None:
        if self._aborts:
            await asyncio.gather(*self._aborts, return_exceptions=True)

    async def _abort(self) -> None:
        if not await self._jarvis.abort():
            self._abort_unconfirmed = True

    async def answer(self, text: str) -> AsyncIterator[str]:
        # An abort still on its way would stop this new answer instead of the old one.
        await self._finish_aborts()
        logger.info(f"To Jarvis: {text!r}")
        for attempt in (1, 2):
            spoke = False
            try:
                async with aclosing(self._jarvis.ask(text)) as deltas:
                    async for delta in deltas:
                        spoke = True
                        yield delta
                return
            except JarvisAnswerFailed as e:
                # A late abort lands once, so asking again is safe. Only before any of
                # the answer was spoken, so nothing is said twice.
                # The unconfirmed abort may land several turns later, so it stays
                # suspected until it has stopped one.
                if e.outcome == "aborted" and self._abort_unconfirmed and not spoke and attempt == 1:
                    self._abort_unconfirmed = False
                    logger.warning("An unconfirmed abort stopped this answer; asking again")
                    continue
                logger.error(str(e))
                yield ANSWER_FAILED
                return
            except JarvisError as e:
                logger.error(str(e))
                yield UNREACHABLE
                return

    def interrupted(self) -> None:
        logger.info("Interrupted; aborting Jarvis's answer")
        # The turn's task is being cancelled, so the abort runs as its own task.
        task = asyncio.create_task(self._abort())
        self._aborts.add(task)
        task.add_done_callback(self._aborts.discard)

    async def cleanup(self):
        await super().cleanup()
        await self._finish_aborts()
        await self._jarvis.close()


class EchoLLMService(_TurnLLMService):
    """Repeats what it heard. For checking the microphone, STT, TTS and barge-in without Jarvis."""

    async def answer(self, text: str) -> AsyncIterator[str]:
        yield f"「{text}」と聞こえました。"
