import asyncio

from aiohttp import web
from aiohttp.test_utils import TestServer

from jarvis_voice.vocabulary import (
    MAX_HINT_CHARS,
    Vocabulary,
    Word,
    corrected,
    hinted,
    katakana,
    read_aloud,
    whisper_hint,
)

TOKEN = "test-token"
FUDOKI = Word("風土記", ("不動機", "ふどき"))


def test_transcripts_get_the_word_for_any_of_its_readings():
    assert corrected("不動機のデータを見て", [FUDOKI]) == "風土記のデータを見て"
    assert corrected("ふどきとフドキ", [FUDOKI]) == "風土記と風土記"
    assert corrected("風土記はそのまま", [FUDOKI]) == "風土記はそのまま"
    assert corrected("なにもない", []) == "なにもない"


def test_longer_spellings_win_and_a_word_put_in_is_not_matched_again():
    words = [Word("AB", ("a",)), Word("X", ("ab",))]
    assert corrected("ab a", words) == "X AB"
    # The word written in contains a spelling of another word; it stays as written.
    assert corrected("a", [Word("ab", ("a",)), Word("Z", ("b",))]) == "ab"


def test_katakana_keeps_everything_but_hiragana():
    assert katakana("ふどきABC漢字") == "フドキABC漢字"


def test_the_hint_lists_the_words_and_fits():
    assert whisper_hint([]) is None
    assert whisper_hint([FUDOKI, Word("Jarvis")]) == "風土記、Jarvis。"
    many = [Word(f"言葉{i}") for i in range(200)]
    hint = whisper_hint(many)
    assert hint is not None and len(hint) <= MAX_HINT_CHARS and hint.endswith("。")


def test_the_voice_reads_words_by_their_first_kana_reading():
    assert read_aloud("風土記のこと", [FUDOKI, Word("Jarvis")]) == "ふどきのこと"
    assert read_aloud("JARVISです", [Word("JARVIS", ("Jarvis", "ジャービス", "じゃーびす"))]) == "ジャービスです"
    assert Word("風土記", ("不動機",)).spoken is None


def test_whisper_gets_the_hint_unless_given_one():
    calls = []
    vocabulary = Vocabulary("http://unused")
    vocabulary.words = [FUDOKI]
    transcribe = hinted(lambda *args, **kwargs: calls.append(kwargs), vocabulary)
    transcribe(b"audio", language="ja")
    transcribe(b"audio", initial_prompt="own")
    assert calls == [{"language": "ja", "initial_prompt": "風土記。"}, {"initial_prompt": "own"}]


def test_reads_the_list_from_the_wrapper_now_and_then_and_keeps_it_when_unreachable(tmp_path):
    token_path = tmp_path / "client-token"
    token_path.write_text(TOKEN + "\n")
    hits = []
    words = [{"word": "風土記", "readings": ["不動機", "ふどき"]}]

    async def handler(request: web.Request) -> web.Response:
        hits.append(request.headers.get("authorization"))
        return web.json_response({"words": words})

    async def body():
        app = web.Application()
        app.router.add_get("/vocabulary", handler)
        server = TestServer(app)
        await server.start_server()
        now = [0.0]
        vocabulary = Vocabulary(str(server.make_url("")), token_path=token_path, ttl=30, clock=lambda: now[0])
        try:
            await vocabulary.refresh()
            assert vocabulary.words == [FUDOKI]
            now[0] = 10
            await vocabulary.refresh()  # within the ttl: not read again
            assert len(hits) == 1
        finally:
            await server.close()
        now[0] = 100
        await vocabulary.refresh()  # the wrapper is gone: the last list stays
        assert vocabulary.words == [FUDOKI]

    asyncio.run(body())
    assert hits == [f"Bearer {TOKEN}"]
