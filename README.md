<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo/jarvish-logo-dark.svg">
    <img src="assets/logo/jarvish-logo.svg" alt="jarvish" height="56">
  </picture>
</h1>

[![CI](https://github.com/wwwyo/jarvish/actions/workflows/ci.yml/badge.svg)](https://github.com/wwwyo/jarvish/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

jarvish runs Jarvis, a personal AI for one owner, on the owner's Mac. You write or talk to it, and it answers in text, small UI pieces and visuals: a black panel that hangs from the Mac's camera notch, a second window for the UI pieces and visuals, and a settings window.

What it does today:

- **Answers with UI 💬**: Jarvis replies with text plus UI pieces (choice buttons, a meter, a list) and, when you ask to be shown something, a visual it draws itself. Pressing a button sends its label back as your reply.
- **Shows what it is doing 👀**: the bars at the left of the notch move and the dot at its right changes colour with what Jarvis is doing (idle, thinking, working a step, answering, waiting on you), and the open panel says what Jarvis is doing right now (「「東京 天気」を検索…」, with the seconds so far), which model answers, with a menu to switch it, and how full that model's context is.
- **Asks before it acts 🙋**: when Claude Code wants to run a command, edit a file or asks you to pick something, a card shows at once; answer by click, by typing or by voice.
- **Talks 🎙️**: a voice prototype on the Mac reads answers aloud and hears yours ([Voice](#voice-prototype)).

Not yet: memory, connections to outside MCP servers.

> Jarvis answers in the language you pick in the settings window (English until you pick another; English and Japanese for now), whatever language you write or speak in. The app's words follow the same pick, and so do the words the wrapper itself writes: the questions on the cards, notices, the steps shown while Jarvis works, and what a change in the settings window came to. Jarvis's built-in instructions and everything else the model reads are in English.

```bash
mise install
bun install
bun run check       # Biome lint and format check (bun run format writes the fixes)
bun run typecheck   # tsc for the wrapper and the app
bun run test        # Vitest unit tests (test/)
bun run build       # the app's page into dist/app
```

Bun installs the packages and runs the scripts; the wrapper itself runs on Node. Use `bun run test` and `bun run build`: plain `bun test` and `bun build` are Bun's own test runner and bundler.

## Jarvis on the Mac (Claude Code)

`wrapper/` is a small Node server on `127.0.0.1` that runs the ordinary interactive Claude Code on the owner's own subscription, in a terminal nobody sees, and turns what it does into events for the desktop app and the voice.

You need Claude Code installed (`claude` on the `PATH` your terminal has) and a Claude subscription. Nothing needs an absolute path: the desktop app reads the `PATH` from your login shell, even when opened from the Finder or the Dock.

```bash
bun install
bun run wrapper   # http://127.0.0.1:8790
```

- **Your login, none of your setup**: Jarvis's Claude Code signs in as your own Claude Code does (the same `~/.claude` folder and Keychain login, or the `CLAUDE_CONFIG_DIR` the wrapper's environment has), so there is nothing to sign in to when you already use Claude Code. It takes nothing else of your own setup:

  | Your own | In Jarvis's Claude Code |
  | --- | --- |
  | `~/.claude/settings.json` (hooks, `env`, permissions, enabled plugins) | Not read: only project settings, those of Jarvis's work folder (`--setting-sources project`), and the wrapper's own `--settings` |
  | Skills, commands and agents in `~/.claude/` | Not read (the same) |
  | Installed plugins | Not loaded; only the plugins named in `JARVIS_PLUGIN_DIRS` or added through Jarvis (below) |
  | `~/.claude/CLAUDE.md` and `rules/` | Not read: `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` (no setting source keeps them out) |
  | MCP servers (`~/.claude.json`, `.mcp.json`, your claude.ai account's) | Not connected: `--strict-mcp-config` with only the wrapper's `mcp.json`, and `ENABLE_CLAUDEAI_MCP_SERVERS=false` |
  | Auto memory | Off (`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`) |

  What is still shared, because it is the same Claude Code: the login itself (signing out in one signs out both), `~/.claude.json` (which folders you trusted, the account, UI state), the transcripts, which go under `~/.claude/projects/` for Jarvis's work folder, and your organization's managed settings.

  Claude's sign-in variables (`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`), every other `*_API_KEY` (unless a server you added names it) and `JARVIS_*` are removed, so it uses the subscription signed in there unless you pick an API key (below). Other variables of the wrapper's environment still reach it.
- **The first-run steps**: the first time the app opens, it covers the whole screen (the desktop blurred by macOS and dimmed, a slow glow moving behind a frosted card, a progress bar at the top) and walks through six short steps before the panel: the language; the agent (Claude Code's sign-in and the model to start with); macOS's permissions and opening at login (「基本機能の有効化」), asked together so none comes up in the middle of a task, as cards on the left, one open at a time, with what it takes shown moving on the right in HTML and CSS (macOS's question with the pointer on Allow, System Settings' Accessibility list with Jarvis's switch turning on, the note macOS shows for a login item): the microphone, the Desktop, Documents and Downloads folders, and Accessibility, which no app can switch on itself, so the step opens System Settings at it and checks again when you come back, and opening Jarvis when you log in; macOS's own questions are worded in [src-tauri/Info.plist](src-tauri/Info.plist), in Japanese on a Mac set to Japanese); the voice; what connecting an MCP server adds, with a button to the settings window's MCP section; and what Jarvis can do, whose Try buttons send an example to Jarvis. The permissions and the voice can be skipped, and the whole setup can be left for later. Quiet music plays during the steps, from the first click, with a mute button at the bottom right; it goes down on the permissions and the voice steps. It is generated in code with Web Audio ([app/setup-music.ts](app/setup-music.ts): a few chords on detuned oscillators, a low-pass filter and an echo), so no recording is shipped and nothing needs a licence. The sign-in is also in the settings window's Agent section. The wrapper keeps the choices in its SQLite file and serves them at `/setup` with the client token; `POST /setup/mac/folders` reads each guarded folder once, on a Mac only, so macOS asks about it then, and answers only whether it could be read.
- **An Anthropic API key instead of the subscription**: under 「アカウントを接続」 (Connect the account) you can pick an Anthropic API key instead of your Claude Code login; it is billed per use, apart from any subscription, which the screen says before you pick it. The key is sent once to the wrapper, which hands it to `security -i` on its standard input and keeps it only in your login keychain (service `jarvish.anthropic-api-key`); it is never written to a file, a log or a settings file, and the wrapper never reads it back. While the API key is picked, the settings file Jarvis's Claude Code starts with names `apiKeyHelper: /usr/bin/security find-generic-password … -w`, so Claude Code reads the key from the Keychain itself (no `ANTHROPIC_API_KEY` in its environment, so Claude Code's "use this custom API key?" question never comes up). Removing the key goes back to your login. Bedrock, Vertex AI and Foundry are listed as coming later.
- **Signing in from the app**: when Claude Code is not signed in, the desktop app starts on a sign-in screen instead of the conversation. Its button runs `claude auth login --claudeai` in a terminal nobody sees, which opens Claude's sign-in page in your browser; the screen moves on by itself once you have signed in, and takes the code the browser shows if it shows one. The app reads and drives it through `GET /claude/sign-in` (`signed-in`, `signed-out`, `waiting` with the link, `not-installed` or `failed`), `POST /claude/sign-in` and `POST /claude/sign-in/code` (`{ code }`), with the client token. Only a Claude subscription login counts as signed in; a Console API key or a key helper of your own shows the sign-in screen, since Jarvis runs on your subscription unless you pick an API key in the app (then the sign-in screen is not shown). Both commands run in the work folder with `--setting-sources project`, as Jarvis's Claude Code does, so a key helper in your own Claude Code settings neither answers for the subscription nor hides it. From a terminal, `bun run wrapper:login` does the same.
- **Trusting the work folder**: the first time Claude Code starts in Jarvis's work folder (`JARVIS_WORKDIR`) it asks whether you trust the folder. The folder is Jarvis's own (point `JARVIS_WORKDIR` only at a folder kept for Jarvis, since it is trusted without asking), so the wrapper reads that question off the hidden screen and picks "Yes, I trust this folder" itself, before the first words go in. Claude Code remembers the answer.
- **Hooks, not the screen**: the wrapper writes a settings file whose hooks run [wrapper/claude-code/hook.mjs](wrapper/claude-code/hook.mjs). Each hook is posted to the wrapper. The words are pasted into the terminal and Escape stops a turn. The screen is only read for a sign-in link and the one-time questions (trusting the work folder, Code Mode). The events follow Orca's Claude Code hooks for "working / waiting / done", less the ones a hidden single-session Claude Code does not need:

  | Hook | What the wrapper does |
  | --- | --- |
  | `SessionStart` | Claude Code is ready for words. |
  | `UserPromptSubmit` | The words were taken. |
  | `PreToolUse` / `PostToolUse` | "Working…" on a tool, with what it does in a few words from its input ([wrapper/tool-labels.ts](wrapper/tool-labels.ts)). The wrapper's tools that draw on the panel are no step. |
  | `PostToolUseFailure` | A failed tool ends too, so "working…" does not hang. |
  | `PermissionRequest` | A question for you: allow or not. Answered by click or by voice; anything but a clear allow (no, no answer in time, a stopped turn) is a no. |
  | `PreToolUse` on `AskUserQuestion` | Claude's own multiple-choice question, asked on screen and by voice. The picked label goes back as the tool's `answers`, which skips the terminal dialog nobody sees. No answer stops the tool. Several picks (`multiSelect`) are asked as one pick for now. |
  | `PermissionDenied` | Auto mode's classifier stopped a step (`JARVIS_CLAUDE_PERMISSION_MODE=auto`). It cannot be undone from a hook, so you are told. |
  | `Notification` (`auth_success`) | Signed in. |
  | `Stop` | The answer and the end of the turn. |
  | `StopFailure` | The turn ended on an API error (limit, sign-in, server). You are told, and the turn ends instead of hanging. |
  | Status line (not a hook) | `statusLine` runs `hook.mjs status`, which posts what Claude Code gives its status line as a `StatusLine` event and draws nothing: the model and how full the context is (`context_window`), sent to the panel as a `status` event when either changes. |

  Left out: `Elicitation` (only the wrapper's own MCP server is connected, and it asks nothing), `SessionEnd` (the wrapper sees the process exit), `Notification` `idle_prompt` / `permission_prompt` (the hooks above already say it), and subagent and compaction hooks.
- **MCP servers, plugins and skills you add**: ask Jarvis (「Notion の MCP をつないで」「このプラグインを足して」「週報のスキルを作って」), or use the settings window (below). 「MCP を見せて」 means these, not Claude Code's own `/mcp` or claude.ai's connectors: Jarvis opens the settings window with `settings_open`, or answers in words with `extensions_list`. It uses its MCP server's `mcp_server_set` / `mcp_server_remove`, `plugin_add` / `plugin_remove`, `skill_set` / `skill_remove` and `extensions_list` tools. They are kept in the wrapper's SQLite file, apart from your own Claude Code. Adding or changing one is asked of you on the card first (removing is not), so nothing Jarvis reads can connect something on its own. When they change, the next message restarts Claude Code and resumes the same session. Servers go into Jarvis's own `mcp.json` beside the `jarvis` server (still with `--strict-mcp-config`; the name `jarvis` is taken). A key is never written in: a header, a url's query or an argument names the variable that holds it (`Bearer ${NOTION_API_KEY}`, `--api-key ${SERVICE_API_KEY}`), Claude Code fills it in, and a `*_API_KEY` reaches Claude Code only when a server names it. `JARVIS_*` and Claude's sign-in variables (`ANTHROPIC_API_KEY` and the others above) are never passed to an added server, by Claude Code or by Pi. A plugin is a folder on the Mac with `.claude-plugin/plugin.json`, passed as `--plugin-dir` with those in `JARVIS_PLUGIN_DIRS`. A skill is written as `SKILL.md` into `.claude/skills/` in Jarvis's work folder, which only Jarvis's Claude Code reads; folders there that Jarvis did not write are left alone, and a skill cannot take one of their names. Tools of an added server ask you before each call, as Claude Code's default mode does, unless you let one run without asking: `mcp_tool_allow` (a tool's name, or `*` for every tool of that server) asks you on the card first, and `mcp_tool_ask` goes back to asking without a card. Changing the server itself (`mcp_server_set`) drops that choice, so a changed server asks again. Claude Code gets these as `permissions.allow` rules (`mcp__notion__search`, or `mcp__notion` for all); Pi skips its card for them.
- **Who Jarvis is, and what it always reads**: `SOUL.md` in the data folder says who Jarvis is and how it behaves, in your words. It is made from [wrapper/SOUL.md](wrapper/SOUL.md) on the first start, is yours to rewrite, and goes into the system prompt (`--append-system-prompt`) beside the built-in instructions. Beside it is your list of what Jarvis always loads, kept in `always.json` in the data folder and read and changed with `GET` / `PUT /always` (`{ items }`, with the client token), which the settings window uses. Each entry is a file on the Mac (`{ "file": "~/notes.md" }`: absolute, from your home folder, or in the data folder) or a resource of an MCP server you added (`{ "server": "memory", "uri": "memory:///USER.md" }`), at most 50, in your order. No entry is treated specially and nothing is cut to a length here; a source that wants a limit keeps it itself. The list is read afresh at the start of each conversation (Claude Code's `SessionStart` hook, which also follows a resume and a compaction, adds it as context) and put in front of Jarvis, each entry in an `<always source="…">` block. An entry that cannot be read within 7 seconds, or at all, is left out: a `notice` of kind `warning` names it and the talk goes on with the rest. A change to the list or to `SOUL.md` restarts Claude Code on the same session before the next message.
- **Code Mode**: Jarvis's Claude Code runs in Claude Code's experimental [Code Mode](https://code.claude.com/docs/en/code-mode): Claude writes JavaScript that calls its tools in one `REPL` tool call, instead of one tool call at a time. The wrapper sets `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` for it (`1`, or `0` with `JARVIS_CLAUDE_CODE_MODE=0`), whatever your own shell says. Each tool call inside a script still passes the same hooks, so the permission questions above are asked as before. Code Mode does not work with Agent Teams, so the settings file sets `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` to `0` (a settings file's `env` wins over your own settings and shell). The first session asks once whether to turn Code Mode on; the wrapper reads that question off the hidden screen (its options numbered or not) and answers yes itself, so it is always on unless `JARVIS_CLAUDE_CODE_MODE=0` keeps it off. There is no switch for it in the app. It needs Claude Code 2.1.323 or later. If you set `JARVIS_CLAUDE_MODEL`, give the model's full name (an alias such as `opus` does not get Code Mode). A session started with Code Mode resumes only with it on, so turning it off starts the next talk afresh.
- **Answering a question**: an `ask` event carries `kind` (`permission` or `question`), the `question` and its `options` (`{ id, label }`). A click posts `{ choice: <option id> }` to `POST /conversations/:id/answers/:askId`. Words sent as a message while a question is open answer it instead of starting a turn: 「許可」「はい」「お願い」 allow, 「やめて」「許可しない」「ううん」 do not, 「1」「2番」 pick by number, and a label picks its option. Click and words close the same question; whichever comes first wins. Words that do not clearly pick one option (「いいです」, 「いや、いいよ」, 「うーん」) are no answer: an `ask-retry` event says how to answer and the question stays open. The word lists are in [wrapper/answers.ts](wrapper/answers.ts).
- **Jev for unclear words**: with `TYPESAFE_API_KEY` set, words the lists cannot read are sent to [Jev](https://typesafe.ai/) (TypeSafe AI), which picks one of the options or "unclear" with a confidence. Allowing a step needs a confidence of 0.9, any other pick 0.7; below that the question is asked again. Only the words heard and the option labels are sent, not a permission question's command or path. See [wrapper/jev.ts](wrapper/jev.ts).
- **Conversation API**: `POST /conversations/:id/messages` (`{ text, key }`; `202 { turnId }` for a new turn, `200 { answered, choice }` or `200 { retry }` while a question is open), `GET /conversations/:id/events` (server-sent events from an offset: `turn-start`, `text-delta`, `ui`, `visual`, `visual-closed`, `tool` (with a `label` saying what the step does), `status` (the model and how full its context is), `ask`, `ask-retry`, `ask-closed`, `notice`, `turn-end`; and `visual-call` and `open-settings`, which have no id because they are never stored or replayed), `POST /conversations/:id/answers/:askId` (`{ choice }`), `POST /conversations/:id/abort`, `GET /conversations/:id/models` (`{ choices, defaultLabel, selected, pending }`, `pending` true while the pick has not answered yet) and `POST /conversations/:id/model` (`{ model }`, one of the choices or `null` for the default), and for the app's visuals `POST /conversations/:id/visual-calls/:callId` (`{ result }` or `{ error }`) and `POST /conversations/:id/visuals/:visualId/changes` (`{ changes }`). The settings window uses `GET /extensions`, `POST` and `DELETE /extensions/mcp-servers[/:name]`, `POST /extensions/mcp-servers/:name/allowed` (`{ tool }`), `DELETE /extensions/mcp-servers/:name/allowed/:tool`, `POST` and `DELETE /extensions/plugins` (`{ path }`, or `?path=`) and `DELETE /extensions/skills/:name`, each answering `{ message }` or `{ error }`. Everything else is stored in one SQLite file in the data folder.
- **Who may call**: requests must name `127.0.0.1` or `localhost` as the host, a page's request must come from an allowed origin (the desktop app's `tauri://localhost`), and clients send the token the wrapper writes to `client-token` in the data folder (readable only by you). The MCP server and the hooks take per-session tokens instead.
- **The jarvis MCP server** (`/mcp`): `show_ui` (the blocks in [src/ui/blocks.ts](src/ui/blocks.ts)), the visual tools (`show_visual`, `update_visual`, `close_visual`, `visual_read`, `visual_query`, `visual_act`, below) and the tools for the Mac (next section). Claude Code calls them without its own prompt; the Mac tools ask through the wrapper's policy instead.

### Working the Mac

Jarvis opens apps and URLs, brings windows forward, moves, resizes and tiles them across displays, and reads and operates apps through the accessibility tree with [agent-desktop](https://github.com/vercel-labs/agent-desktop) (pinned `1.3.1`, no screenshots). Web pages it needs to work in open in a Chrome of its own that remembers your sign-ins, through [agent-browser](https://agent-browser.dev) (pinned `0.44.0`): when a page exposes [WebMCP](https://github.com/webmachinelearning/webmcp) tools, Jarvis uses those before clicking. The tools are in [wrapper/control/](wrapper/control/).

| Tool | What it does | Kind |
| --- | --- | --- |
| `desktop_list` | Running apps, windows, displays | look |
| `desktop_open` | Launch an app, or open a URL in an app or the default browser (`open -a`) | open (an app or a page on this Mac) / visit (any other URL) |
| `desktop_window` | Focus, minimize, maximize, restore, move, resize, place on half or all of a display | arrange |
| `desktop_read` | An app's accessibility tree with refs | look |
| `desktop_act` | Click, type, press keys, select, toggle, scroll | operate |
| `desktop_quit` | Quit an app | quit |
| `browser_open` / `browser_close` | Open a page in Jarvis's tab, close that tab | open / visit, as above |
| `browser_tools` | The page's WebMCP tools and their inputs | look |
| `browser_call_tool` | Run one of the page's WebMCP tools | operate |
| `browser_read` / `browser_act` | Read the page, click, fill, select when it has no tool for the job | look / operate |

- **The policy**: each kind is `allow`, `ask` or `deny`. By default look, open (apps, and pages on `localhost`, `*.localhost`, `127.0.0.0/8` and `[::1]`) and arrange are allowed; visit (any other URL: an address can carry what Jarvis read out to another site), operate and quit ask every time on the usual card (click or voice); and panel (working a visual Jarvis drew, below) is allowed. The card shows Jarvis's sentence and, under it, the exact command or page-tool input that will run, so the two can be compared. Change it in `control-policy.json` in the data folder, for example `{"operate": "allow", "quit": "deny", "panel": "ask"}`; it is read when the wrapper starts. A page saying its tool is read-only does not skip the question.
- **Web apps Jarvis builds**: Jarvis is told to build them with UI SDK and to hand its agent to the browser with `registerTools(createAgent(...), { allow })` from `@ui-sdk/react/agent`, so the page has WebMCP tools (`snapshot`, `query`, `act`) where the browser supports WebMCP. Jarvis then drives it with `browser_tools` and `browser_call_tool`, under the same policy as any other page, and falls back to `browser_read` and `browser_act` where there are none.
- **Accessibility**: macOS must allow the app that starts the wrapper (Jarvis.app, or the terminal running `bun run wrapper`) in System Settings > Privacy & Security > Accessibility (Device Control and Data Access on macOS 27). Until it does, the tools say so, a notice appears, and Jarvis offers once to open that settings page; switching it on is yours. Screen Recording is not needed.
- **Jarvis's own Chrome**: agent-browser starts a Chrome of its own (Chrome for Testing if `agent-browser install` put one in its cache, else the Chrome in `/Applications`) in a window of its own, with WebMCP switched on and nothing to set up. Its profile is kept in `browser-profile` in the data folder (only you can read it), so when a page needs you to sign in, you sign in once in that window and Jarvis stays signed in there next time. Jarvis never asks for or types a password. Your everyday Chrome and its tabs are never touched, and Jarvis's Chrome is closed when the wrapper stops. Operating a page and visiting a site off this Mac ask first by default, because the sites you signed in to there act as you.

  If you would rather Jarvis use your everyday Chrome, set `JARVIS_BROWSER=own`: agent-browser then attaches to it (`--auto-connect`) and works only in a tab it opens for itself (`--pin-tab`), never closing your Chrome or your other tabs, and lets go after 10 minutes without use. That needs remote debugging switched on in Chrome 144 or later (`chrome://inspect/#remote-debugging`; Chrome asks you to Allow the first time), and, for pages that offer WebMCP tools, `chrome://flags/#enable-webmcp-testing` in Chrome 149 or later. Calling WebMCP tools through the attachment has not yet been tried on a real Mac. What a page or an app shows comes back to Jarvis marked as untrusted data.
- **Nothing is logged**: the CLIs keep their state (snapshot refs, the browser's socket) in `control/` in the data folder, emptied when the wrapper starts and stops. No traces are written.

| Variable | Default |
| --- | --- |
| `JARVIS_PORT` | `8790` |
| `JARVIS_DATA_DIR` | `~/Library/Application Support/Jarvis` |
| `JARVIS_WORKDIR` | `~/Jarvis` (the folder Claude Code works in) |
| `JARVIS_CLAUDE_BIN` | `claude` |
| `JARVIS_CLAUDE_MODEL` | Claude Code's own default |
| `JARVIS_CLAUDE_MODELS` | `claude-fable-5-2,claude-opus-5-5,claude-sonnet-5-5,claude-haiku-5-5` (the models the panel can switch to; empty offers none) |
| `JARVIS_PLUGIN_DIRS` | none (`:`-separated) |
| `JARVIS_ASK_TIMEOUT_SECONDS` | `120` (per question) |
| `JARVIS_CLAUDE_PERMISSION_MODE` | `default` (`auto` lets Claude Code's classifier decide; `acceptEdits`) |
| `JARVIS_CLAUDE_CODE_MODE` | on (`0` turns Claude Code's Code Mode off) |
| `TYPESAFE_API_KEY` | unset: Jev is off and only the word lists read answers |
| `JARVIS_BROWSER` | `separate` (a Chrome of Jarvis's own that keeps your sign-ins; `own` for your everyday Chrome, in Jarvis's own tab) |
| `JARVIS_ALLOWED_ORIGINS` | none besides the desktop app's (`,`-separated) |
| `JARVIS_HARNESS` | `claude-code` (`pi` to think with Pi, below) |
| `JARVIS_PI_MODEL` | none; required with `pi`, as `provider/model-id` |
| `JARVIS_PI_MODELS` | none (more `provider/model-id`s the panel can switch to, `,`-separated) |
| `JARVIS_PI_THINKING` | the model's default (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`) |

### Pi instead of Claude Code

With `JARVIS_HARNESS=pi`, Jarvis thinks with [Pi](https://www.npmjs.com/package/@earendil-works/pi-agent-core) (`pi-agent-core` and `pi-ai`) inside the wrapper instead of Claude Code. It needs no Claude Code and no subscription; it pays per use with a model provider's API key.

```bash
JARVIS_HARNESS=pi JARVIS_PI_MODEL=anthropic/claude-sonnet-4-6 bun run wrapper
```

- **The key**: set the provider's own variable when you start the wrapper (for example `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `OPENROUTER_API_KEY`; pi-ai's README lists them all). At start the wrapper prints which variable the key comes from, never the key. Without one, a turn ends with a notice asking you to set it. Claude Code never sees these variables.
- **Same tools, same questions**: Pi's tools are the wrapper's own MCP server, named as Claude Code sees them (`mcp__jarvis__show_ui`, …), so every step on the Mac passes the same policy and the same cards. It also gets `ask_owner`, which asks you to pick one option, like Claude Code's own question tool.
- **SOUL.md and the always-load list**: as above, put into the system prompt each time the agent is built, with the same warning for what cannot be read.
- **History**: each conversation's messages are kept in the wrapper's SQLite file (`transcripts`), so a restart picks the talk up again. The system prompt and tools are written fresh from today's instructions each time.
- **What you added**: Pi connects the MCP servers you added (above) the same way, names their tools `mcp__<server>__<tool>`, and asks you before each call. Each server's own instructions go into Pi's system prompt, as Claude Code puts them in its own. Your skills are listed in its instructions, and it reads one with `read_skill`. Plugins are Claude Code's own, so Pi does not use them. When what you added changes, the next message builds Pi's agent again on the kept talk.
- **Nothing else**: Pi has no shell or file tools of its own here, and requests carry no attribution headers.

## The desktop app (Tauri)

A black panel that hangs from the Mac's camera notch, over the menu bar and every other window, and a second window for what Jarvis shows. It is a [Tauri 2](https://tauri.app/) app: the page is [app/](app/), the native side [src-tauri/](src-tauri/).

```bash
bun run desktop         # development: Vite on 127.0.0.1:1420 and the window
bun run desktop:build   # Jarvis.app in src-tauri/target/release/bundle/macos/
```

- **The panel** ([app/App.tsx](app/App.tsx), [app/Notch.tsx](app/Notch.tsx)): a black shape hung from the top of the screen like the camera notch, square at the top with curved ears where it meets the menu bar and round at the bottom. On a Mac with a notch it is just wider than the notch and as tall as the menu bar, and leaves the camera's width empty ([src-tauri/src/notch.rs](src-tauri/src/notch.rs) reads both from `NSScreen` and puts the window above the menu bar on every Space); on one without, it is a small tab at the top centre with Jarvis's activity in it. At rest it shows only that: at the left, bars that move with the voice and with what Jarvis is doing (thinking, working a step, answering); at the right, a dot coloured by the same, amber while Jarvis waits on you. It grows down when there is something to show (a question Jarvis waits on, an answer coming in, a notice) and folds back up a while after the answer is read; a click on it opens or closes it by hand. Open, it shows what Jarvis is doing right now, the gear for the settings window, a question (answered by a click, or by words in the box or the voice), the last exchange only (your words and Jarvis's answer; earlier turns are not listed), a one-line box to type in (Enter sends) with the send or stop button, and the model and its context. There is no microphone button and no hotkey: the voice is always on. The window is transparent, has no title bar and is sized to the panel. Open, the panel is glass below its black top row, after Apple's Liquid Glass: the black melts into a dark glass that shows the desktop behind it, blurred, with a rim of light along its edge. A page cannot blur what is behind its window, so the glass is a native view under the page at the card's place and with its round corners ([src-tauri/src/glass.rs](src-tauri/src/glass.rs)): Liquid Glass (`NSGlassEffectView`) on macOS 26 and later, the dark HUD blur (`NSVisualEffectView`) before that; the card stays black wherever there is no glass. The first-run card, the settings window's section bar and the lone controls that float over the screen are glass drawn in CSS the same way (a thin fill, the content behind blurred and made more vivid, a light rim, nested corners and capsule buttons); content is never glass, and what sits on glass is a plain fill. With Reduce Transparency on, the glass turns solid. Buttons across the panel, the first-run steps and the settings window carry [Lucide](https://lucide.dev/) icons (`lucide-react`).
- **The voice in the panel** ([app/voice.ts](app/voice.ts)): the panel joins its own microphone and speaker to the voice bot ([Voice](#voice-prototype)) over WebRTC as soon as it shows, with no button, and joins again by itself, waiting longer each time, when the bot is not running yet or the line drops, with the web view's echo cancelling on, and Jarvis's voice plays in the panel. While it is on, the notch's bars move with how loud the voices are (yours and Jarvis's; [app/voice-level.ts](app/voice-level.ts) can make it one of them). If the web view says it is not cancelling echo, the panel says to use headphones. The first-run steps ask macOS for the microphone; if it is refused, the panel says so and stops joining (`NSMicrophoneUsageDescription` in [src-tauri/Info.plist](src-tauri/Info.plist); the signed app also carries the audio-input entitlement in [src-tauri/Entitlements.plist](src-tauri/Entitlements.plist)). Visual frames are refused the microphone and camera.
- **The window for UI pieces and visuals** ([app/Canvas.tsx](app/Canvas.tsx), `canvas.html`): the UI pieces and visuals Jarvis makes show here, in the order they came, not in the panel; the answer in the panel says how many went there, with a button to bring the window forward. The window is made hidden when the app starts, comes forward by itself when something new is shown, and closing it only hides it, so a visual stays drawn and keeps answering Jarvis's calls.
- **The wrapper**: when nothing listens on `127.0.0.1:<JARVIS_PORT>`, the app starts `node wrapper/main.ts` in this repository (or `JARVIS_REPO`) with the `PATH` your login shell sets (asked once, `$SHELL -ilc`, given up after 5 seconds; then mise's and Homebrew's folders and the app's own `PATH`, in that order) and Node from `JARVIS_NODE` or that `PATH`. Claude Code, and the MCP servers Jarvis starts, inherit the same `PATH`, so `claude`, `npx` or `uvx` are found as in your terminal. The app writes the wrapper's output to `wrapper.log` in the data folder, and stops it on quit. A wrapper you started yourself is used as it is; while developing, start it with `JARVIS_ALLOWED_ORIGINS=http://127.0.0.1:1420`.
- **Opening at login** ([src-tauri/src/login.rs](src-tauri/src/login.rs)): a switch in the first-run steps and the settings window's general section writes a LaunchAgent, `~/Library/LaunchAgents/dev.wwwyo.jarvis.plist`, that opens the app once when you log in, or removes it. Nothing is written until you turn it on, and only the installed Jarvis.app can turn it on (a development build in `target/` is rebuilt and cleaned).
- **macOS private API**: the panel's transparent window needs Tauri's `macos-private-api` (`macOSPrivateApi` in [src-tauri/tauri.conf.json](src-tauri/tauri.conf.json)), so the app cannot go on the Mac App Store; it is built and run from this repository.
- **The token**: the app's native side reads `client-token` from the data folder and hands it to the page, which keeps it in memory only.
- **First start**: if Claude Code is not signed in, the app opens on a sign-in screen ([app/SignIn.tsx](app/SignIn.tsx)) and shows the conversation once you have signed in in the browser (see [Signing in from the app](#jarvis-on-the-mac-claude-code)). Already signed in to Claude Code, you go straight to the conversation.
- **The settings window** ([app/Settings.tsx](app/Settings.tsx), `settings.html`): the gear in the panel's top-right corner, or asking Jarvis (「MCP を見せて」「設定を開いて」, the `settings_open` tool, sent to the panel as a live event that is never stored), brings it forward. Its first section lists the MCP servers, plugins and skills you added, with which tools of each server run without asking. There you add a server (http, sse or stdio, with the same checks as Jarvis's tool: a key only as `${NAME}`) or a plugin folder, remove any of them, let a tool (or `*`) run without asking, or have it ask again. Your own click there is the yes, so no card is asked, and anything that adds, removes or loosens takes a second press. Skills are added by asking Jarvis. It reads and changes them through the wrapper's `/extensions` routes, with the same host, origin and install-token checks as the conversation. Each setting is a section ([app/Settings.tsx](app/Settings.tsx), `SECTIONS`), so more can be added beside it. The general section picks the language: the wrapper keeps it (`GET` and `PUT /language`, `{ language }`, with the same checks), tells it to Jarvis with each message (Claude Code's `UserPromptSubmit` hook adds it; Pi rebuilds its instructions when it changes), and the voice can read it from there. The app's words are in [app/i18n/](app/i18n/) and the wrapper's in [wrapper/words/](wrapper/words/), one file per language with the same keys, and the languages are listed in [src/language.ts](src/language.ts), so a language is added there. The always-load section shows where `SOUL.md` is (you edit the file itself) and keeps the list of what Jarvis always loads: add a file or a resource of a server you added, remove one, or move it up or down, saved with `PUT /always`. The voice section ([app/SettingsVoice.tsx](app/SettingsVoice.tsx)) picks the speech recognition model from the hearing crate's menu (accuracy, speed and size of each; download, cancel and remove; only a downloaded model that knows the picked language can be chosen) and the speaking engine and voice from the speaking crate (only engines and voices for the picked language; a local AivisSpeech or VOICEVOX must be running to list its voices), with a sample to listen to. The app's native side ([src-tauri/src/voice.rs](src-tauri/src/voice.rs)) answers these for the settings window only, downloads with the Mac's `curl` over https only (the hearing crate checks each file's checksum before a model counts), keeps the models in `models/` and the choices in `voice.json` in the data folder. Like the canvas, it is made hidden and closing it only hides it.
- **The bottom-left corner**: what Jarvis is doing now (the step's words, or 「考えています…」 with the step before, the steps and seconds so far), the model that answers and how full its context is (tokens taken of the window, as of its last answer). The menu switches the model for this conversation, kept in the wrapper's SQLite file: Claude Code starts again on the same session with `--model` at the next message (Pi builds its agent again on the kept talk), so the corner says 「次の発言から」 until then. Claude's choices are full names, since Code Mode does not take aliases.
- **What hooks raise is prebuilt**: permission requests, Claude's questions, auto mode's blocks, errors, limits and sign-in come with fixed cards ([app/AskCard.tsx](app/AskCard.tsx), [app/NoticeCard.tsx](app/NoticeCard.tsx)) and show at once; no model is asked to draw them. Links open in the browser only for Claude's own sign-in hosts.
- **Visuals Jarvis draws**: when you ask to be shown something, Jarvis can call `show_visual` with its own HTML and scripts (SVG, canvas, animation). [UI SDK](https://ui-sdk.dev) (`window.UI`), React (`window.React`, `window.render`) and [htm](https://github.com/developit/htm) (`window.html`, JSX without a build) are loaded first, to use or not ([app/visual-runtime.ts](app/visual-runtime.ts)). The visual runs in a sandboxed frame with an opaque origin, served by the app's own `visual:` scheme. Its policy blocks fetch, connections, frames and forms, and the frame turns off WebRTC and DNS prefetching before the visual runs, since the policy does not cover them in WebKit. It cannot reach the page, the token, the wrapper or your files, and the page's `frame-src` keeps it from navigating elsewhere. This makes sending data out hard, not impossible: the wall is no stronger than WebKit under it.
- **Jarvis works its own visuals**: the frame also starts UI SDK's agent (`createAgent`) before the visual renders, so Jarvis can read a visual's components (`visual_read`, `visual_query`) and change them (`visual_act`, the panel kind of the policy) through UI SDK's own agent bridge, and redraw (`update_visual`) or close (`close_visual`) it by the id `show_visual` returned. A call goes to the app as a live event, the app passes it into the frame by `postMessage`, and the answer comes back the same way ([wrapper/visuals.ts](wrapper/visuals.ts), [app/visual-bridge.ts](app/visual-bridge.ts)). What you change in a visual (a switch, a slider) is kept for Jarvis's next `visual_read`. The frame still has no network and no line to the wrapper of its own; what it answers is treated as data.

## Voice in Rust (hearing, speaking)

The voice is being moved into the desktop app as two Rust libraries. So far the settings window uses their menus (models and their downloads, engines and voices); the voice itself still runs in the prototype below.

- [hearing/](hearing): when you start and finish talking (Silero VAD, Smart Turn v3.2), whether talking over Jarvis means "stop" or only 「うん」, and transcription with the model you choose (Whisper large-v3-turbo or SenseVoice), with the model list, downloads and checksums.
- [speaking/](speaking): Jarvis's voice from the engine you choose: macOS `say` (default), or AivisSpeech or VOICEVOX running on the Mac, with your own AivisSpeech models.

Both follow one language setting (English by default, never guessed). Each has its own README; CI runs their tests on Linux.

## Voice (prototype)

[voice/](voice) lets you talk to Jarvis on a Mac. It is a small Python app on [Pipecat](https://github.com/pipecat-ai/pipecat) in front of the wrapper: what you say is transcribed on the Mac, sent to the wrapper as a message in the conversation `main` (the one the app shows), and Jarvis's answer is read aloud. It reads the wrapper's client token from the data folder and needs no API key of its own.

```
The panel's microphone (always on), or a browser tab (mic, speakers, echo cancelling) ──WebRTC──▶ voice/bot.py
  Silero VAD + Smart Turn v3 ─▶ MLX Whisper (Japanese) ─▶ quiet gate ─▶ the wrapper (127.0.0.1:8790) ─▶ AivisSpeech (or macOS say)
```

- **Always listening** while the panel is open (or the tab is connected), with no button to press. Speak whenever you like; Smart Turn decides when you have finished.
- **Barge in**: speaking while Jarvis talks stops its voice, and the answer it was still writing is aborted.
- **Questions by voice**: when Jarvis asks something (allow a step, pick an option), the question is read out and what you say next answers it, the same as a click on the app's card. Barging in does not abort the turn while a question waits.
- **Quiet mode**: say 「黙って」 (or 「静かに」「ストップ」). Jarvis stops and stays quiet, and what you say meanwhile is not sent. Call it by name (「ジャービス、…」) to bring it back; that sentence is answered. The words are fixed lists in [voice/jarvis_voice/quiet.py](voice/jarvis_voice/quiet.py).
- **Read along**: the app shows the same conversation: the last exchange in the panel, UI pieces and visuals in their window.
- **Vocabulary**: names and terms Whisper gets wrong are kept in the wrapper and fixed as the words come in. Ask Jarvis to add one (「風土記を単語帳に足して。ふどき、不動機とも出る」); it uses the `vocabulary_set`, `vocabulary_list` and `vocabulary_remove` tools of its MCP server. Each word has its right spelling and a list of the other ways it comes out, readings, other spellings and mishearings alike (ふどき, フドキ, 不動機). Each word is given to Whisper as its initial prompt; then a transcript gets the word wherever it has one of those (a hiragana reading counts in katakana too), and the voice reads the word by the first of them in kana. When Jarvis notices it was misheard, it asks whether to add the word. The voice reads the list from `GET /vocabulary` (with the client token) every 30 seconds at most, so a new word counts from the next few sentences. The list lives only in the wrapper's SQLite file; nothing else fills or reads it.

Why these parts: MLX Whisper (large-v3-turbo) and [AivisSpeech](https://aivis-project.com/speech/) run on the Mac, are free, and handle Japanese; AivisSpeech sounds far more natural than macOS's `say`, which is kept as the fallback while AivisSpeech is not running. Pipecat's own local voices (Kokoro, Piper) are weak at Japanese and Pipecat has no AivisSpeech service, so [voice/jarvis_voice/aivis_tts.py](voice/jarvis_voice/aivis_tts.py) calls its HTTP API. The microphone and speaker are the app's panel (a web view) or a browser tab instead of the bot's own local audio because the web view cancels the echo of Jarvis's own voice, which would otherwise interrupt it. The bot's server takes only the panel's page and its own (`/client`) unless `PIPECAT_ALLOWED_ORIGINS` names others ([voice/jarvis_voice/panel.py](voice/jarvis_voice/panel.py)).

To run it on an Apple Silicon Mac:

1. Start Jarvis: open the desktop app, or run `bun run wrapper` ([Jarvis on the Mac](#jarvis-on-the-mac-claude-code)).
2. Install AivisSpeech from https://aivis-project.com/speech/ (the Mac app, free) and open it once. Its first start downloads the default voice and a language model (about 900 MB). While the app is open, its engine answers on http://127.0.0.1:10101. To run only the engine, without the app's window:

   ```bash
   /Applications/AivisSpeech.app/Contents/Resources/AivisSpeech-Engine/run
   ```

   More voices can be added in the app (Settings > Manage voice models) or from [AivisHub](https://hub.aivis-project.com/).
3. In another terminal:

   ```bash
   cd voice
   mise install                 # uv (or install uv any other way)
   cp .env.example .env         # voice, speed, conversation and model; no keys
   uv sync
   uv run python -m jarvis_voice.aivis_tts   # lists AivisSpeech's voices: style id, speaker/style
   uv run bot.py
   ```

4. The panel joins by itself once the bot runs. Allow the microphone when macOS asks (the first-run steps ask for it) (System Settings > Privacy & Security > Microphone turns it back on). Or open http://localhost:7860/client in a browser, allow the microphone and connect. The first run downloads the Whisper model (about 1.6 GB), so the first answer is slow.

The voice is set in `.env`:

- `AIVIS_SPEAKER`: a style id, a speaker name or `speaker/style` from the list above. Empty uses the first installed voice.
- `VOICE_SPEED`: how fast Jarvis talks, 1.0 being the voice's own pace (0.5 to 2.0). It is 1.2 by default.
- If AivisSpeech is not running, or the voice is not installed, each sentence is read with `say` instead, and the log says why. AivisSpeech is tried again for the next sentence, so opening the app is enough. `say` follows `VOICE_SPEED` unless `SAY_RATE` is set, and `SAY_VOICE` picks its voice (System Settings > Accessibility > Spoken Content > System voice > Manage Voices adds better ones; `say -v '?'` lists them). `TTS_ENGINE=say` uses `say` alone.

`VOICE_BRAIN=echo` in `.env` repeats what it heard instead of asking Jarvis, to check the microphone, transcription and speech without the wrapper. Claude Code thinks before it answers, so spoken replies come after a pause. If Jarvis keeps interrupting itself, use headphones.

`uv run pytest` and `uv run ruff check .` check it; CI runs them on Linux. The audio path itself (microphone, MLX Whisper, AivisSpeech, `say`) runs only on a Mac and is not tested in CI.

## License

[MIT](LICENSE). The logo's wordmark is outlined from [Inter](https://github.com/rsms/inter) under the [SIL Open Font License](assets/logo/OFL-Inter.txt).
