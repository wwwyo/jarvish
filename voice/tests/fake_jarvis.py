"""A stand-in for jarvish's /agents/jarvis/<id> routes, enough for the client."""

import asyncio
import json

from aiohttp import web


class FakeJarvis:
    def __init__(
        self,
        answer: list[str],
        outcome: str = "completed",
        hang: bool = False,
        abort_delay: float = 0,
        late_abort_hits: int | None = None,
    ):
        self.answer = answer
        self.outcome = outcome
        # Keep the first answer open forever, as Jarvis does while it thinks.
        self.hang = hang
        # How long an abort takes to reach the server.
        self.abort_delay = abort_delay
        self.received: list[dict] = []
        self.aborts = 0
        # "post" and "abort" in the order the server got them.
        self.events: list[str] = []
        # The submission number a late abort stops, as Jarvis's conversation-wide abort would.
        self.late_abort_hits = late_abort_hits
        self._abort_landed = asyncio.Event()

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_post("/agents/jarvis/{id}", self.post)
        app.router.add_get("/agents/jarvis/{id}", self.updates)
        app.router.add_post("/agents/jarvis/{id}/abort", self.abort)
        return app

    async def post(self, request: web.Request) -> web.Response:
        self.received.append(await request.json())
        self.events.append("post")
        return web.json_response(
            {
                "streamUrl": str(request.url),
                "offset": f"0000000000000000_{len(self.received):016d}",
                "submissionId": f"s{len(self.received)}",
                "uid": "u",
            },
            status=202,
        )

    async def updates(self, request: web.Request) -> web.StreamResponse:
        assert request.query["view"] == "updates"
        assert request.query["live"] == "sse"
        number = int(request.query["offset"].split("_")[1])
        submission = f"s{number}"
        response = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
        await response.prepare(request)

        async def send(chunks: list[dict]):
            await response.write(f"event: data\ndata:{json.dumps(chunks, ensure_ascii=False)}\n\n".encode())
            await response.write(b'event: control\ndata:{"streamNextOffset":"x","upToDate":true}\n\n')

        await response.write(b": heartbeat\n\n")
        # Another conversation turn's text must not be spoken.
        await send([{"type": "message-started", "messageId": "other", "submissionId": "s0"}])
        await send([{"type": "message-delta", "messageId": "other", "kind": "text", "delta": "前の返事"}])
        if number == self.late_abort_hits:
            await self._abort_landed.wait()
            await send([{"type": "submission-settled", "submissionId": submission, "outcome": "aborted"}])
            return response
        await send([{"type": "message-started", "messageId": "m1", "submissionId": submission}])
        await send([{"type": "message-delta", "messageId": "m1", "kind": "reasoning", "delta": "考え中"}])
        for delta in self.answer:
            await send([{"type": "message-delta", "messageId": "m1", "kind": "text", "delta": delta}])
        if self.hang and number == 1:
            await asyncio.Event().wait()
        await send(
            [
                {"type": "message-completed", "messageId": "m1"},
                {"type": "submission-settled", "submissionId": submission, "outcome": self.outcome},
            ]
        )
        return response

    async def abort(self, request: web.Request) -> web.Response:
        # Shielded: the abort still lands after the client has given up waiting.
        await asyncio.shield(asyncio.ensure_future(self._land_abort()))
        return web.json_response({"aborted": True})

    async def _land_abort(self):
        await asyncio.sleep(self.abort_delay)
        self.aborts += 1
        self.events.append("abort")
        self._abort_landed.set()
