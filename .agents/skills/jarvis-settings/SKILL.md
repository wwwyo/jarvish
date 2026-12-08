---
name: jarvis-settings
description: How to add, change or remove what the user keeps in Jarvis (MCP servers and their keys and variables, which of their tools run without asking, Claude Code plugins, skills), the speech vocabulary, the hosts work sessions' commands may reach, and Jarvis's own language, voice, effort, sign-in and permission mode. Read it before changing any of them.
---

# What the user keeps in Jarvis

The user's MCP servers are the ones in Jarvis (`extensions_list`, or the settings window with `settings_open`), not Claude Code's `/mcp` or claude.ai's connectors. Change them only when the user asks. A change works from the next message: Jarvis restarts and the conversation carries on.

## MCP servers

- `mcp_server_set` adds a server or replaces the one with the same name: pass every field again when changing one.
- http and sse take `url` and `headers`; stdio takes `command`, `args` and `env` (the names of environment variables to pass).
- Never write a key or token itself. Write `${VARIABLE_NAME}` in a header or an arg, for example `{"Authorization": "Bearer ${NOTION_TOKEN}"}`. A header value that is not secret (a team id, a version) is written as it is. A variable can't go in the url.
- `${NAME}` is filled from the variables kept in Jarvis (`extensions_list` names them; the values stay in the Keychain and you never see them), or else from the environment. When a `${NAME}` has no value yet, `mcp_server_set`'s card asks the user to type it, hidden. `variable_set` asks for one on its own, and `variable_remove` lets one go once no server names it. Never ask for a key's value in the conversation, by text or by voice, and never send the user to the settings window for it.
- `mcp_tool_allow` lets one tool, or `*` for all of them, run without asking; `mcp_tool_ask` undoes it. Changing a server makes its tools ask again.

## Plugins and skills

- `plugin_add` takes the absolute path of a Claude Code plugin folder on the Mac. Plugins work only with Claude Code.
- `skill_set` takes a name (lowercase letters, digits and -), a one-line description of when to use it, and the steps in Markdown. It replaces a skill with the same name.

## Language, voice, effort, sign-in and permission mode

- `settings_read` shows each one now and its choices. Change one only when the user asks.
- `language_set` and `voice_set` (an engine, a voice, or both, as `settings_read` lists them for the language) change at once.
- `effort_set` takes `default` or one of the levels `settings_read` lists for the model now, and holds from the next message.
- `sign_in_set` switches Claude Code between the subscription and an API key; the card takes the key, hidden, when none is kept. `api_key_remove` lets the key go. Never ask for the key in the conversation.
- `permission_mode_set`: `auto`, `default` (ask each time), `acceptEdits` or `bypassPermissions` (never ask; MCP tools set to ask still ask).

## The network of work sessions' commands

- Jarvis runs no commands itself; work sessions do. Their commands run in a sandbox that reaches no host until the user allows it. `settings_read` lists the hosts allowed.
- `network_allow` asks the user on the card to allow one host (`registry.npmjs.org`), or `*.example.com` for every name under it. Ask for the one host the command needs, never a wide one such as `*.com`. It holds from the next command, in running work too, until the user removes it.
- `network_remove` takes a host back without a card. The user also sees and removes them in the settings window (Allowed).
- A command outside the sandbox asks on the card unless the user always allowed it: that exact line, or its leading words (`gh pr …`); `settings_read` lists them. Commands that delete `/` or the home folder, or erase a disk, never run.

## Speech vocabulary

- `word` is the right spelling (風土記, Jarvis). `readings` is how it is said in the user's language (ふどき, ジャービス); the voice reads the word as the first one. `mistakes` is what speech-to-text writes instead (不動機, Jervis). Any reading or mistake heard is replaced by the word.
- `vocabulary_set` replaces an entry already there, so pass every reading and mistake again when fixing one.
