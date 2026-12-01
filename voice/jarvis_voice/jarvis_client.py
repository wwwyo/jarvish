"""A small client for one Jarvis conversation, over Flue's agent HTTP protocol.

It speaks the same routes the chat UI uses (``/agents/jarvis/<conversation>``):

- ``POST /<id>`` admits a user message and returns its ``submissionId`` and ``offset``
- ``GET /<id>?view=updates&offset=...&live=sse`` streams what Jarvis writes after that offset
- ``POST /<id>/abort`` stops the running answer

The protocol is documented in ``@flue/cli``'s ``docs/reference/streaming-protocol.md``.
"""

import json
from collections.abc import AsyncIterator
from typing import Any
from urllib.parse import quote

import aiohttp
from loguru import logger

# Admitting a message and aborting are quick on a healthy jarvish; a server that
# accepts the connection but never answers must not hold the conversation up.
REQUEST_TIMEOUT = aiohttp.ClientTimeout(total=10)
ABORT_TIMEOUT = aiohttp.ClientTimeout(total=5)


class JarvisError(Exception):
    """Jarvis could not be reached, or its answer failed."""


class JarvisAnswerFailed(JarvisError):
    """Jarvis was reached, but its answer ended as failed or aborted."""

    def __init__(self, outcome: str | None, error: Any):
        super().__init__(f"Jarvis's answer ended as {outcome}: {error}")
        self.outcome = outcome


def text_deltas(chunks: list[dict[str, Any]], submission_id: str, mine: set[str]) -> tuple[list[str], bool]:
    """Pick this submission's answer text out of a batch of update chunks.

    Args:
        chunks: One SSE ``data`` event, already parsed.
        submission_id: The submission whose answer we want.
        mine: Assistant message ids that belong to that submission. Updated in place.

    Returns:
        The text deltas in order, and whether the submission settled.

    Raises:
        JarvisError: The submission settled as failed or aborted.
    """
    deltas: list[str] = []
    for chunk in chunks:
        kind = chunk.get("type")
        if kind == "message-started" and chunk.get("submissionId") == submission_id:
            mine.add(chunk["messageId"])
        elif kind == "message-delta" and chunk.get("kind") == "text" and chunk.get("messageId") in mine:
            deltas.append(chunk["delta"])
        elif kind == "submission-settled" and chunk.get("submissionId") == submission_id:
            _raise_unless_completed(chunk.get("outcome"), chunk.get("error"))
            return deltas, True
        elif kind == "conversation-reset":
            # A reset replaces the whole state (compaction). Its snapshot may already
            # hold our settlement; text in it was either streamed already or is lost.
            for settlement in chunk.get("snapshot", {}).get("settlements", []):
                if settlement.get("submissionId") == submission_id:
                    _raise_unless_completed(settlement.get("outcome"), settlement.get("error"))
                    return deltas, True
    return deltas, False


def _raise_unless_completed(outcome: str | None, error: Any) -> None:
    if outcome != "completed":
        raise JarvisAnswerFailed(outcome, error)


async def sse_events(response: aiohttp.ClientResponse) -> AsyncIterator[tuple[str, str]]:
    """Yield ``(event, data)`` pairs from a server-sent events response."""
    event, data = "message", []
    async for raw in response.content:
        line = raw.decode("utf-8").rstrip("\r\n")
        if not line:
            if data:
                yield event, "\n".join(data)
            event, data = "message", []
        elif line.startswith(":"):
            continue  # heartbeat comment
        else:
            name, _, value = line.partition(":")
            value = value.removeprefix(" ")
            if name == "event":
                event = value
            elif name == "data":
                data.append(value)


class JarvisClient:
    """Sends one utterance at a time to a Jarvis conversation and streams the answer."""

    def __init__(
        self,
        base_url: str,
        conversation: str,
        session: aiohttp.ClientSession | None = None,
        abort_timeout: aiohttp.ClientTimeout = ABORT_TIMEOUT,
    ):
        self._abort_timeout = abort_timeout
        self._url = f"{base_url.rstrip('/')}/agents/jarvis/{quote(conversation, safe='')}"
        self._session = session
        self._own_session = session is None

    async def _client(self) -> aiohttp.ClientSession:
        if self._session is None or self._session.closed:
            # No session-wide read timeout: a live stream stays open while Jarvis
            # thinks. Short requests set their own deadlines.
            self._session = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=None, connect=5))
            self._own_session = True
        return self._session

    async def ask(self, text: str) -> AsyncIterator[str]:
        """Send ``text`` as the owner's message and yield Jarvis's answer as it streams."""
        session = await self._client()
        try:
            async with session.post(
                self._url, json={"kind": "user", "body": text}, timeout=REQUEST_TIMEOUT
            ) as response:
                if response.status != 202:
                    raise JarvisError(f"Jarvis refused the message: HTTP {response.status} {await response.text()}")
                admission = await response.json()
        except (aiohttp.ClientError, TimeoutError) as e:
            raise JarvisError(f"Jarvis is not reachable at {self._url}: {e!r}") from e

        submission_id = admission["submissionId"]
        params = {"view": "updates", "offset": admission["offset"], "live": "sse"}
        mine: set[str] = set()
        try:
            async with session.get(self._url, params=params) as response:
                if response.status != 200:
                    raise JarvisError(f"Jarvis's stream failed: HTTP {response.status} {await response.text()}")
                async for event, data in sse_events(response):
                    if event != "data":
                        continue
                    deltas, settled = text_deltas(json.loads(data), submission_id, mine)
                    for delta in deltas:
                        yield delta
                    if settled:
                        return
        except aiohttp.ClientError as e:
            raise JarvisError(f"Lost Jarvis's stream: {e}") from e
        raise JarvisError("Jarvis's stream ended before the answer settled")

    async def abort(self) -> bool:
        """Stop whatever Jarvis is doing in this conversation.

        Returns whether Jarvis confirmed the abort. On a timeout or error the abort
        may still land later, so the caller cannot count on the old answer having stopped.
        """
        session = await self._client()
        try:
            async with session.post(f"{self._url}/abort", timeout=self._abort_timeout) as response:
                await response.read()
                return response.ok
        except (aiohttp.ClientError, TimeoutError) as e:
            logger.warning(f"Jarvis did not confirm the abort ({e!r}); it may still land on the next turn")
            return False

    async def close(self) -> None:
        if self._own_session and self._session is not None:
            await self._session.close()
