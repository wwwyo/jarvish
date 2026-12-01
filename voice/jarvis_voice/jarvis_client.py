"""A small client for one Jarvis conversation, over the wrapper's conversation API on the Mac.

It speaks the same API the desktop app uses (wrapper/app.ts), with the client token the wrapper writes to
``client-token`` in its data folder (readable only by the owner):

- ``POST /conversations/<id>/messages`` takes the owner's words. With no question open they start a turn
  (``202 {turnId, seq}``); while Jarvis is asking something they answer it (``200 {answered}``), or, when
  they pick no option, ``200 {retry, message}`` says how to answer.
- ``GET /conversations/<id>/events?after=<seq>`` streams what happens after an event, as server-sent events.
- ``POST /conversations/<id>/abort`` stops the turn in progress.

When Jarvis asks something in the middle of a turn (a permission, a question), the client says the question
and stops there, keeping the turn. The owner's next words answer it, and the client carries on with the turn
from where it stopped.
"""

import json
import os
import uuid
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any
from urllib.parse import quote

import aiohttp
from loguru import logger

# Sending words and aborting are quick on a healthy wrapper; one that accepts the connection but never
# answers must not hold the conversation up. Reading an answer with Jev can take a few seconds.
REQUEST_TIMEOUT = aiohttp.ClientTimeout(total=15)
ABORT_TIMEOUT = aiohttp.ClientTimeout(total=5)

CLOSED_ALREADY = "その質問はもう閉じていました。"


class JarvisError(Exception):
    """Jarvis could not be reached, or its answer failed."""


class JarvisAnswerFailed(JarvisError):
    """Jarvis was reached, but its answer ended as failed or aborted."""

    def __init__(self, outcome: str | None, error: Any = None):
        super().__init__(f"Jarvis's answer ended as {outcome}: {error}")
        self.outcome = outcome


def default_token_path() -> Path:
    """Where the wrapper keeps the client token (the same rule as wrapper/config.ts)."""
    data_dir = os.getenv("JARVIS_DATA_DIR")
    if data_dir:
        return Path(data_dir) / "client-token"
    if os.uname().sysname == "Darwin":
        return Path.home() / "Library" / "Application Support" / "Jarvis" / "client-token"
    return Path.home() / ".local" / "share" / "jarvis" / "client-token"


async def sse_events(response: aiohttp.ClientResponse) -> AsyncIterator[tuple[str | None, str, str]]:
    """Yield ``(id, event, data)`` from a server-sent events response."""
    event_id, event, data = None, "message", []
    async for raw in response.content:
        line = raw.decode("utf-8").rstrip("\r\n")
        if not line:
            if data:
                yield event_id, event, "\n".join(data)
            event_id, event, data = None, "message", []
        elif line.startswith(":"):
            continue  # keep-alive comment
        else:
            name, _, value = line.partition(":")
            value = value.removeprefix(" ")
            if name == "id":
                event_id = value
            elif name == "event":
                event = value
            elif name == "data":
                data.append(value)


class JarvisClient:
    """Sends one utterance at a time to a Jarvis conversation and streams what Jarvis says back."""

    def __init__(
        self,
        base_url: str,
        conversation: str,
        session: aiohttp.ClientSession | None = None,
        abort_timeout: aiohttp.ClientTimeout = ABORT_TIMEOUT,
        token_path: Path | None = None,
    ):
        self._abort_timeout = abort_timeout
        self._url = f"{base_url.rstrip('/')}/conversations/{quote(conversation, safe='')}"
        self._token_path = token_path or default_token_path()
        self._session = session
        self._own_session = session is None
        # The turn being followed, and the last of its events already read.
        self._turn: str | None = None
        self._after = 0
        # The question Jarvis is waiting on, if it asked one.
        self._open_ask: str | None = None

    @property
    def asking(self) -> bool:
        """Whether Jarvis is waiting for an answer to a question it asked."""
        return self._open_ask is not None

    def _headers(self) -> dict[str, str]:
        try:
            token = self._token_path.read_text().strip()
        except OSError as e:
            raise JarvisError(f"No client token at {self._token_path}; is the wrapper running?") from e
        return {"authorization": f"Bearer {token}"}

    async def _client(self) -> aiohttp.ClientSession:
        if self._session is None or self._session.closed:
            # No session-wide read timeout: a live stream stays open while Jarvis thinks. Short requests set
            # their own deadlines.
            self._session = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=None, connect=5))
            self._own_session = True
        return self._session

    async def ask(self, text: str) -> AsyncIterator[str]:
        """Send ``text`` as the owner's words and yield what Jarvis says, as it streams."""
        session = await self._client()
        try:
            async with session.post(
                f"{self._url}/messages",
                json={"text": text, "key": str(uuid.uuid4())},
                headers=self._headers(),
                timeout=REQUEST_TIMEOUT,
            ) as response:
                if response.status not in (200, 202):
                    raise JarvisError(f"Jarvis refused the words: HTTP {response.status} {await response.text()}")
                result = await response.json()
        except (aiohttp.ClientError, TimeoutError) as e:
            raise JarvisError(f"Jarvis is not reachable at {self._url}: {e!r}") from e

        if "turnId" in result:
            self._turn, self._after, self._open_ask = result["turnId"], result["seq"], None
        elif "retry" in result:
            yield result["message"]
            return
        elif "answered" in result or "closed" in result:
            if "closed" in result:
                yield CLOSED_ALREADY
            self._open_ask = None
            if self._turn is None:
                return
        else:
            return  # the same words again (duplicate)
        async for words in self._follow():
            yield words

    async def _follow(self) -> AsyncIterator[str]:
        """Yield what Jarvis says in the followed turn until it ends or asks something."""
        session = await self._client()
        try:
            async with session.get(
                f"{self._url}/events", params={"after": str(self._after)}, headers=self._headers()
            ) as response:
                if response.status != 200:
                    raise JarvisError(f"Jarvis's stream failed: HTTP {response.status} {await response.text()}")
                async for event_id, _event, data in sse_events(response):
                    if event_id is not None:
                        self._after = int(event_id)
                    event = json.loads(data)
                    kind = event.get("type")
                    mine = event.get("turnId") in (self._turn, None)
                    if kind == "text-delta" and event.get("turnId") == self._turn:
                        yield event["text"]
                    elif kind == "notice":
                        yield event["message"]
                    elif kind == "ask" and mine:
                        self._open_ask = event["askId"]
                        yield event["spoken"]
                        return
                    elif kind == "turn-end" and event.get("turnId") == self._turn:
                        self._turn = None
                        if event.get("reason") != "completed":
                            raise JarvisAnswerFailed(event.get("reason"))
                        return
        except aiohttp.ClientError as e:
            raise JarvisError(f"Lost Jarvis's stream: {e}") from e
        raise JarvisError("Jarvis's stream ended before the turn did")

    async def abort(self) -> bool:
        """Stop whatever Jarvis is doing in this conversation.

        Not while Jarvis waits on a question: an abort would close it as no. Returns whether Jarvis confirmed
        the abort. On a timeout or error the abort may still land later, so the caller cannot count on the old
        answer having stopped.
        """
        if self.asking:
            return True
        session = await self._client()
        try:
            async with session.post(
                f"{self._url}/abort", headers=self._headers(), timeout=self._abort_timeout
            ) as response:
                await response.read()
                return response.ok
        except (aiohttp.ClientError, TimeoutError, JarvisError) as e:
            logger.warning(f"Jarvis did not confirm the abort ({e!r}); it may still land on the next turn")
            return False

    async def close(self) -> None:
        if self._own_session and self._session is not None:
            await self._session.close()
