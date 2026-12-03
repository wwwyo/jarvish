"""Who may connect to the voice bot's own server.

The Jarvis app's panel now holds the microphone and speaker and connects to the
bot from its own page. Pipecat's runner lets any page connect unless it is given
a list (``--allowed-origins`` or ``PIPECAT_ALLOWED_ORIGINS``), so by default the
bot only takes the panel and its own page on this Mac (``/client``).
"""

import os
from collections.abc import MutableMapping

ORIGINS = (
    # The panel in the built app (macOS), and in development (`bun run desktop`).
    "tauri://localhost",
    "http://tauri.localhost",
    "http://127.0.0.1:1420",
    # The bot's own page, which still works in a browser tab.
    "http://localhost:7860",
    "http://127.0.0.1:7860",
)


def keep_to_this_mac(env: MutableMapping[str, str] = os.environ) -> None:
    """Allow only the panel and the bot's own page, unless the owner set a list."""
    if not env.get("PIPECAT_ALLOWED_ORIGINS", "").strip():
        env["PIPECAT_ALLOWED_ORIGINS"] = ",".join(ORIGINS)
