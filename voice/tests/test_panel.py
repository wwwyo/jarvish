from jarvis_voice.panel import ORIGINS, keep_to_this_mac


def test_allows_the_panel_and_the_bots_own_page_by_default():
    env: dict[str, str] = {}
    keep_to_this_mac(env)
    assert env["PIPECAT_ALLOWED_ORIGINS"].split(",") == list(ORIGINS)
    assert "tauri://localhost" in ORIGINS


def test_keeps_the_owners_own_list():
    env = {"PIPECAT_ALLOWED_ORIGINS": "http://example.test"}
    keep_to_this_mac(env)
    assert env["PIPECAT_ALLOWED_ORIGINS"] == "http://example.test"


def test_an_empty_list_counts_as_unset():
    env = {"PIPECAT_ALLOWED_ORIGINS": " "}
    keep_to_this_mac(env)
    assert env["PIPECAT_ALLOWED_ORIGINS"].split(",") == list(ORIGINS)
