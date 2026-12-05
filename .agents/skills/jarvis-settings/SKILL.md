---
name: jarvis-settings
description: How to add, change or remove what the user keeps in Jarvis (MCP servers and their keys and variables, which of their tools run without asking, Claude Code plugins, skills) and the speech vocabulary. Read it before changing any of them.
---

# What the user keeps in Jarvis

The user's MCP servers are the ones in Jarvis (`extensions_list`, or the settings window with `settings_open`), not Claude Code's `/mcp` or claude.ai's connectors. Change them only when the user asks. Every change is confirmed on a card, so don't ask again in your text. A change works from the next message: Jarvis restarts and the conversation carries on.

## MCP servers

- `mcp_server_set` adds a server or replaces the one with the same name: pass every field again when changing one.
- http and sse take `url` and `headers`; stdio takes `command`, `args` and `env` (the names of environment variables to pass).
- Never write a key or token itself. Write `${VARIABLE_NAME}` in a header or an arg, for example `{"Authorization": "Bearer ${NOTION_TOKEN}"}`. A header value that is not secret (a team id, a version) is written as it is. A variable can't go in the url.
- `${NAME}` is filled from the variables kept in Jarvis (`extensions_list` names them; the values stay in the Keychain and you never see them), or else from the environment. When a `${NAME}` has no value yet, `mcp_server_set`'s card asks the user to type it, hidden. `variable_set` asks for one on its own, and `variable_remove` lets one go once no server names it. Never ask for a key's value in the conversation, by text or by voice, and never send the user to the settings window for it.
- `mcp_tool_allow` lets one tool, or `*` for all of them, run without asking; `mcp_tool_ask` undoes it. Changing a server makes its tools ask again.

## Plugins and skills

- `plugin_add` takes the absolute path of a Claude Code plugin folder on the Mac. Plugins work only with Claude Code.
- `skill_set` takes a name (lowercase letters, digits and -), a one-line description of when to use it, and the steps in Markdown. It replaces a skill with the same name.

## Speech vocabulary

- `word` is the right spelling (風土記, Jarvis). `readings` is how it is said in the user's language (ふどき, ジャービス); the voice reads the word as the first one. `mistakes` is what speech-to-text writes instead (不動機, Jervis). Any reading or mistake heard is replaced by the word.
- `vocabulary_set` replaces an entry already there, so pass every reading and mistake again when fixing one.
