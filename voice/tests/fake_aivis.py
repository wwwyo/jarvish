"""A stand-in for AivisSpeech Engine's /speakers, /audio_query and /synthesis."""

import io
import json
import wave

from aiohttp import web

SPEAKERS = [
    {
        "name": "まい",
        "speaker_uuid": "a",
        "styles": [{"name": "ノーマル", "id": 888753760}, {"name": "上機嫌", "id": 888753761}],
    },
    {"name": "花音", "speaker_uuid": "b", "styles": [{"name": "ノーマル", "id": 1325133120}]},
]


def tone_wav(seconds: float = 0.5, rate: int = 44100) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(rate)
        audio.writeframes(b"\x01\x00" * int(seconds * rate))
    return buffer.getvalue()


class FakeAivis:
    def __init__(self, speakers: list[dict] = SPEAKERS, html_on: str | None = None):
        self.speakers = speakers
        # A path answered with an HTML page, as when something else listens on the port.
        self.html_on = html_on
        # (text, style id, speed) for each sentence synthesized.
        self.spoken: list[tuple[str, int, float]] = []

    def app(self) -> web.Application:
        app = web.Application(middlewares=[self.html_middleware])
        app.router.add_get("/speakers", self.list_speakers)
        app.router.add_post("/audio_query", self.audio_query)
        app.router.add_post("/synthesis", self.synthesis)
        return app

    @web.middleware
    async def html_middleware(self, request: web.Request, handler) -> web.StreamResponse:
        if request.path == self.html_on:
            return web.Response(text="<html>not AivisSpeech</html>", content_type="text/html")
        return await handler(request)

    async def list_speakers(self, request: web.Request) -> web.Response:
        return web.json_response(self.speakers)

    async def audio_query(self, request: web.Request) -> web.Response:
        speaker = int(request.query["speaker"])
        if speaker not in [style["id"] for s in self.speakers for style in s["styles"]]:
            return web.json_response({"detail": "unknown speaker"}, status=422)
        return web.json_response({"kana": request.query["text"], "speedScale": 1.0})

    async def synthesis(self, request: web.Request) -> web.Response:
        query = json.loads(await request.read())
        self.spoken.append((query["kana"], int(request.query["speaker"]), query["speedScale"]))
        return web.Response(body=tone_wav(), content_type="audio/wav")
