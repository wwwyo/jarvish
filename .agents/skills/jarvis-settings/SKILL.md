---
name: jarvis-settings
description: How to add, change or remove what the user keeps in Jarvis (MCP servers, the secrets their keys are kept in, which of their tools run without asking, Claude Code plugins, skills), the speech vocabulary, what is always allowed, and Jarvis's own settings (its name, language, model, effort, permission mode, SOUL.md, memory, debug mode, sign-in, the transcription model, dictation and its commands, opening at login). Read it before changing any of them.
---

# What the user keeps in Jarvis

The user's MCP servers are the ones in Jarvis (`extensions_list`, or the settings window with `settings_open`), not Claude Code's `/mcp` or claude.ai's connectors. Change them only when the user asks. A change works from the next message: Jarvis restarts and the conversation carries on.

## MCP servers

- `mcp_server_set` adds a server or replaces the one with the same name: pass every field again when changing one.
- http and sse take `url` and `headers`; stdio takes `command`, `args` and `env` (the names of environment variables to pass).
- Never write a key or token itself. Write `${NAME}` in a header or an arg, for example `{"Authorization": "Bearer ${NOTION_TOKEN}"}`. A header value that is not secret (a team id, a version) is written as it is. A secret can't go in the url.
- `${NAME}` is filled from the secrets kept in Jarvis (`extensions_list` names them; the values stay in the Keychain and you never see them), or else from the environment. When a `${NAME}` has no value yet, `mcp_server_set`'s card asks the user to type it, hidden. `secret_set` asks for one on its own, and `secret_remove` lets one go once no server names it. Never ask for a key's value in the conversation, typed or said, and never send the user to the settings window for it. Secrets are not only for MCP servers: frames' fetch and the dictation check read them too.
- A server that asks for a sign-in (Linear, Notion, Sentry, Vercel and the like) is added with its url alone, with no Authorization header: once the user allows `mcp_server_set`'s card, a second card names where they sign in, and the browser opens once they allow that. `extensions_list` says which servers are signed in and which need a sign-in; `mcp_server_sign_in` opens the browser again, after its card, and `mcp_server_sign_out` signs out. The server's tools come from the user's next message once they have signed in. Never ask for a token instead.
- `mcp_tool_allow` lets one tool, or `*` for all of them, run without asking; `mcp_tool_ask` undoes it. Both take an added server's name or a plugin's server (`plugin_…`, as `extensions_list` names it). Changing a server makes its tools ask again.

## Plugins and skills

- `plugin_add` takes the absolute path of a Claude Code plugin folder on the Mac. With `from`, the path of a plugin already added, it moves that one to the new folder. Plugins work only with Claude Code.
- The user's own installed Claude Code plugins are carried with the setting `carried_plugins` (below), not with `plugin_add`.
- `skill_set` takes a name (lowercase letters, digits and -), a one-line description of when to use it, and the steps in Markdown. It replaces a skill with the same name.

## Jarvis's settings

- `settings_read` shows every setting with its value now and its choices, then the sign-in and what is always allowed. Change one only when the user asks.
- `setting_set` takes `{ "setting": { "key": …, "value": … } }`, one setting at a time. The schema lists each key's values.
- `assistant` takes `name` and `calling` (how speech hears the name); `soul` is the whole text of SOUL.md, so read it first and pass all of it; `always_load` and `carried_plugins` are whole lists, so pass every item again.
- `permission_mode` (`auto`, `default` to ask each time, `acceptEdits`, `bypassPermissions` never to ask; MCP tools set to ask still ask), `debug`, `memory_folder`, `soul`, `carried_plugins`, `always_load` and `commands` ask the user on the card every time, either way. The others change at once.
- `model` and `effort` are this conversation's, from the next message. `language` changes what the user reads and how Jarvis answers at once.
- `transcription_model` and `start_at_login` live in the app, so the panel answers for them: `settings_read` says they are unavailable when it is not open, and `setting_set` fails with why. `transcription_model` takes a downloaded model's id; for one not downloaded the settings window opens for the user to download it. `start_at_login` asks on the card every time.
- `dictation` on: what the user says while holding the `dictation_key` (right Option until they pick other modifier keys) is typed wherever the keyboard focus is (never into a password field); without the key it always comes to you. A turn said to you without the key is checked by the model of `command_model` against the `commands` that are on before you get it, and one that asks for a command runs it instead of reaching you; the same model reads a spoken answer to a card that was not clear. It needs that model's key as a secret (its choices name it) and is skipped without it; when the user wants it, offer `secret_set` for it.
- `commands` is the whole list of dictation commands (a name and a description of when to use it, and a page, an app or a line of text to type); pass every command again and keep each id.
- `sign_in_set` switches Claude Code between the subscription and an API key; the card takes the key, hidden, when none is kept. `api_key_remove` lets the key go. Never ask for the key in the conversation.

## The network of work sessions' commands

- Jarvis runs no commands itself; work sessions do. Their commands run in a sandbox that reaches no host until the user allows it. `settings_read` lists the hosts allowed.
- `network_allow` asks the user on the card to allow one host (`registry.npmjs.org`), or `*.example.com` for every name under it. Ask for the one host the command needs, never a wide one such as `*.com`. It holds from the next command, in running work too, until the user removes it.
- `allowed_remove` takes back, without a card, a host (`kind: "host"`), a command allowed outside the sandbox (`kind: "command"`, the line as `settings_read` lists it) or a frame's read (`kind: "frame_read"`, with `frame` and `host`). The user also sees and removes them in the settings window (Allowed).
- A command outside the sandbox asks on the card unless the user always allowed it: that exact line, or its leading words (`gh pr …`); `settings_read` lists them. Commands that delete `/` or the home folder, or erase a disk, never run.

## Speech vocabulary

- `word` is the right spelling (風土記, PRD, Jarvis). `readings` is how it is said, in kana, for a word not said as written (ふどき, ピーアールディー, ジャービス). Fill the readings yourself; do not ask the user for them.
- When the user asks you to remember a word, add it with `vocabulary_set`. The recognizer writes the word when the sound fits.
- `vocabulary_set` replaces an entry already there, so pass every reading again when fixing one. To rename an entry, pass the old word as `was`.
