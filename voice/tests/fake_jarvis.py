"""A stand-in for the wrapper's conversation API (wrapper/app.ts), enough for the voice client."""

import asyncio
import json

from aiohttp import web

TOKEN = "test-token"


class FakeJarvis:
    def __init__(
        self,
        answer: list[str],
        outcome: str = "completed",
        hang: bool = False,
        abort_delay: float = 0,
        late_abort_hits: int | None = None,
        ask: dict | None = None,
        after_answer: list[str] | None = None,
    ):
        self.answer = answer
        self.outcome = outcome
        # Keep the first turn open forever, as Jarvis does while it thinks.
        self.hang = hang
        # How long an abort takes to reach the server.
        self.abort_delay = abort_delay
        # The turn number a late abort stops, as the wrapper's conversation-wide abort would.
        self.late_abort_hits = late_abort_hits
        # A question Jarvis asks after its answer, and what it says once the question is answered.
        self.ask = ask
        self.after_answer = after_answer or []
        self.received: list[dict] = []
        self.aborts = 0
        # "post" and "abort" in the order the server got them.
        self.events: list[str] = []
        self.unauthorized = 0
        self._log: list[dict] = []
        self._changed = asyncio.Condition()
        self._turns = 0
        self._open_ask: str | None = None
        self._abort_landed = asyncio.Event()

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_post("/conversations/{id}/messages", self.messages)
        app.router.add_get("/conversations/{id}/events", self.stream)
        app.router.add_post("/conversations/{id}/abort", self.abort)
        return app

    def _authorized(self, request: web.Request) -> bool:
        ok = request.headers.get("authorization") == f"Bearer {TOKEN}"
        if not ok:
            self.unauthorized += 1
        return ok

    async def _append(self, event: dict) -> int:
        async with self._changed:
            self._log.append(event)
            self._changed.notify_all()
            return len(self._log)

    async def messages(self, request: web.Request) -> web.Response:
        if not self._authorized(request):
            return web.Response(status=401, text="unauthorized")
        body = await request.json()
        self.received.append(body)
        self.events.append("post")
        if self._open_ask:
            ask_id = self._open_ask
            if body["text"] in ("許可", "はい"):
                self._open_ask = None
                await self._append({"type": "ask-closed", "askId": ask_id, "choice": "allow", "by": "person"})
                asyncio.ensure_future(self._finish_after_answer())
                return web.json_response({"answered": ask_id, "choice": "allow"})
            return web.json_response({"retry": ask_id, "message": "「許可」か「やめて」で答えてください。"})
        self._turns += 1
        turn = f"t{self._turns}"
        seq = await self._append({"type": "turn-start", "turnId": turn, "text": body["text"]})
        asyncio.ensure_future(self._play(turn, self._turns))
        return web.json_response({"turnId": turn, "seq": seq}, status=202)

    async def _play(self, turn: str, number: int) -> None:
        # Another turn's text must not be spoken.
        await self._append({"type": "text-delta", "turnId": "t0", "text": "前の返事"})
        if number == self.late_abort_hits:
            await self._abort_landed.wait()
            await self._append({"type": "turn-end", "turnId": turn, "reason": "aborted"})
            return
        for delta in self.answer:
            await self._append({"type": "text-delta", "turnId": turn, "text": delta})
        if self.hang and number == 1:
            return
        if self.ask:
            self._open_ask = "a1"
            self._ask_turn = turn
            await self._append({"type": "ask", "turnId": turn, "askId": "a1", **self.ask})
            return
        await self._append({"type": "turn-end", "turnId": turn, "reason": self.outcome})

    async def _finish_after_answer(self) -> None:
        for delta in self.after_answer:
            await self._append({"type": "text-delta", "turnId": self._ask_turn, "text": delta})
        await self._append({"type": "turn-end", "turnId": self._ask_turn, "reason": self.outcome})

    async def stream(self, request: web.Request) -> web.StreamResponse:
        if not self._authorized(request):
            return web.Response(status=401, text="unauthorized")
        after = int(request.query.get("after", "0"))
        response = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
        await response.prepare(request)
        await response.write(b": keep-alive\n\n")
        sent = after
        while True:
            async with self._changed:
                await self._changed.wait_for(lambda seen=sent: len(self._log) > seen)
                batch = self._log[sent:]
            for event in batch:
                sent += 1
                data = json.dumps(event, ensure_ascii=False)
                await response.write(f"id: {sent}\nevent: {event['type']}\ndata: {data}\n\n".encode())

    async def abort(self, request: web.Request) -> web.Response:
        if not self._authorized(request):
            return web.Response(status=401, text="unauthorized")
        # Shielded: the abort still lands after the client has given up waiting.
        await asyncio.shield(asyncio.ensure_future(self._land_abort()))
        return web.Response(status=204)

    async def _land_abort(self):
        await asyncio.sleep(self.abort_delay)
        self.aborts += 1
        self.events.append("abort")
        self._abort_landed.set()
