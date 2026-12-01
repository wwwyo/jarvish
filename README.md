<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo/jarvish-logo-dark.svg">
    <img src="assets/logo/jarvish-logo.svg" alt="jarvish" height="56">
  </picture>
</h1>

[![CI](https://github.com/wwwyo/jarvish/actions/workflows/ci.yml/badge.svg)](https://github.com/wwwyo/jarvish/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

jarvish runs Jarvis, a personal AI for one owner. You write to it, and it answers in text and small UI pieces.

What it does today:

- **Answers with UI 💬**: send a message and Jarvis replies with text plus UI pieces (choice buttons, a meter, a list). Pressing a button sends its label back as your reply.
- **Settings over MCP 🔧**: the model, how hard it thinks, and extra instructions can be read and changed with MCP tools. Jarvis uses the same tools to change its own settings.
- **Only the owner gets in 🔒**: `jarvish.wwwyo.dev` is meant to sit behind Cloudflare Access, and the Worker verifies the Access JWT as well.

Not yet: memory (only the plug-in point exists), connections to outside MCP servers, a production deploy. Voice is a prototype that runs on a Mac ([Voice](#voice-prototype)).

> The chat UI and Jarvis's built-in instructions are written in Japanese, the owner's language. Jarvis answers in whatever language you write in.

## Getting started (local)

Install node and pnpm with [mise](https://mise.jdx.dev/).

```bash
mise install
pnpm install
cp .dev.vars.example .dev.vars   # fill in ANTHROPIC_API_KEY yourself
pnpm dev                         # http://localhost:5173
```

If Jarvis answers in the browser, it works. Conversations are separated by `?c=<name>` in the URL (`main` by default).

```bash
pnpm check       # Biome lint and format check (pnpm format writes the fixes)
pnpm typecheck   # wrangler types generates the Env types, then tsc
pnpm test        # Vitest unit tests (test/)
pnpm build       # Worker and UI into dist/
pnpm test:e2e    # browser tests (tests/), see below
```

`pnpm test:e2e` runs [e2e](https://e2e.tester.army) against `vite dev`. It needs `OPENCODE_API_KEY` and `OPENCODE_E2E_MODEL` in the environment (the owner keeps them in mise + age) and a Playwright Chromium (`pnpm exec playwright install chromium`). It is not run in CI.

## How it works

```
Browser (web/) ──/agents/jarvis/<conversation>──▶ Worker (src/app.ts) ──▶ Jarvis (src/agents/jarvis.ts, a Flue Durable Object)
               ──/mcp──────────────────────────▶ Settings MCP (src/mcp/server.ts) ──▶ JarvisSettings (src/settings/store.ts, Durable Object)
```

- **Changing the model**: the default is `DEFAULT_MODEL` in [src/settings/models.ts](src/settings/models.ts) (`anthropic/claude-opus-5-5`). The usable providers are `PROVIDERS` in the same file (anthropic, openai, google), which [flue.config.ts](flue.config.ts) reads. To switch the model of a running Jarvis, change `model` with the MCP tool `update_settings`. It takes effect from the next message (from the one after that when changed from outside).
- **Settings over MCP**: `/mcp` (Streamable HTTP, stateless) has `get_settings`, `list_models` and `update_settings`. There is one set of settings for the whole Worker, held by the Durable Object `JarvisSettings`. Jarvis calls the same MCP server inside the Worker without going over the network, so changes from outside and from Jarvis itself see the same values.
- **Memory plug-in point**: replace `memory` in [src/memory/use-memory.ts](src/memory/use-memory.ts) with an implementation of `MemoryPort` from [src/memory/port.ts](src/memory/port.ts). Text returned by `recall()` reaches Jarvis as instructions, and a `connection` adds that MCP server's tools.
- **Workspace (Cloudflare Computer)**: each conversation has its own `/workspace`, used through Flue's standard `bash`, `grep`, `glob`, `read`, `write` and `edit` tools. Files stay in the conversation's Durable Object SQLite (up to about 10 GB). The shell is the just-bash (JavaScript) of [`@cloudflare/computer`](https://github.com/cloudflare/computer), running in a Dynamic Worker created by Worker Loader: no native commands, npm or outbound network. The wiring is [src/sandboxes/cloudflare-computer.ts](src/sandboxes/cloudflare-computer.ts) (Flue's blueprint `sandbox/cloudflare-computer@1` as is), `WorkspaceServiceProxy` in [src/cloudflare.ts](src/cloudflare.ts), and `useSandbox` plus the `cloudflare` re-export in [src/agents/jarvis.ts](src/agents/jarvis.ts). `@cloudflare/computer` is a Cloudflare early preview; a Linux container (Cloudflare Sandbox) is not used yet.
- **UI pieces**: Jarvis shows pieces with the `show_ui` tool, and the page ([web/Blocks.tsx](web/Blocks.tsx)) draws them with [vercel-labs/ui](https://github.com/vercel-labs/ui) (`@ui-sdk/react`). Their shape is defined in [src/ui/blocks.ts](src/ui/blocks.ts).

## On the Mac (Claude Code, in progress)

Jarvis is moving onto the owner's Mac so it can work the Mac itself. `wrapper/` is that part: a small Node server on `127.0.0.1` that runs the ordinary interactive Claude Code on the owner's own subscription, in a terminal nobody sees, and turns what it does into events for the chat UI and the voice. The desktop app (`app/`, below) is its UI; the voice does not talk to it yet.

You need Claude Code installed (`claude` on the `PATH`) and a Claude subscription.

```bash
pnpm install
pnpm wrapper:login   # once: Claude Code opens with Jarvis's own settings. Sign in, then type /exit
pnpm wrapper         # http://127.0.0.1:8790
```

- **Kept apart from your own Claude Code**: Jarvis's Claude Code has its own folder (`CLAUDE_CONFIG_DIR`, by default `~/Library/Application Support/Jarvis/claude`) for its login, history and settings. It reads only that folder's user settings (`--setting-sources user`), only the wrapper's MCP server (`--strict-mcp-config`), and only plugins named in `JARVIS_PLUGIN_DIRS`. `ANTHROPIC_API_KEY` and similar variables are removed, so it always uses the subscription signed in there.
- **Hooks, not the screen**: the wrapper writes a settings file whose hooks run [wrapper/claude-code/hook.mjs](wrapper/claude-code/hook.mjs). Each hook is posted to the wrapper. The words are pasted into the terminal and Escape stops a turn. The screen is only read for a sign-in link. The events follow Orca's Claude Code hooks for "working / waiting / done", less the ones a hidden single-session Claude Code does not need:

  | Hook | What the wrapper does |
  | --- | --- |
  | `SessionStart` | Claude Code is ready for words. |
  | `UserPromptSubmit` | The words were taken. |
  | `PreToolUse` / `PostToolUse` | "Working…" on a tool. |
  | `PostToolUseFailure` | A failed tool ends too, so "working…" does not hang. |
  | `PermissionRequest` | A question for you: allow or not. Answered by click or by voice; anything but a clear allow (no, no answer in time, a stopped turn) is a no. |
  | `PreToolUse` on `AskUserQuestion` | Claude's own multiple-choice question, asked on screen and by voice. The picked label goes back as the tool's `answers`, which skips the terminal dialog nobody sees. No answer stops the tool. Several picks (`multiSelect`) are asked as one pick for now. |
  | `PermissionDenied` | Auto mode's classifier stopped a step (`JARVIS_CLAUDE_PERMISSION_MODE=auto`). It cannot be undone from a hook, so you are told. |
  | `Notification` (`auth_success`) | Signed in. |
  | `Stop` | The answer and the end of the turn. |
  | `StopFailure` | The turn ended on an API error (limit, sign-in, server). You are told, and the turn ends instead of hanging. |

  Left out: `Elicitation` (only the wrapper's own MCP server is connected, and it asks nothing), `SessionEnd` (the wrapper sees the process exit), `Notification` `idle_prompt` / `permission_prompt` (the hooks above already say it), and subagent and compaction hooks.
- **Answering a question**: an `ask` event carries `kind` (`permission` or `question`), the `question` and its `options` (`{ id, label }`). A click posts `{ choice: <option id> }` to `POST /conversations/:id/answers/:askId`. Words sent as a message while a question is open answer it instead of starting a turn: 「許可」「はい」「お願い」 allow, 「やめて」「許可しない」「ううん」 do not, 「1」「2番」 pick by number, and a label picks its option. Click and words close the same question; whichever comes first wins. Words that do not clearly pick one option (「いいです」, 「いや、いいよ」, 「うーん」) are no answer: an `ask-retry` event says how to answer and the question stays open. The word lists are in [wrapper/answers.ts](wrapper/answers.ts).
- **Jev for unclear words**: with `TYPESAFE_API_KEY` set, words the lists cannot read are sent to [Jev](https://typesafe.ai/) (TypeSafe AI), which picks one of the options or "unclear" with a confidence. Allowing a step needs a confidence of 0.9, any other pick 0.7; below that the question is asked again. Only the words heard and the option labels are sent, not a permission question's command or path. See [wrapper/jev.ts](wrapper/jev.ts).
- **Conversation API**: `POST /conversations/:id/messages` (`{ text, key }`; `202 { turnId }` for a new turn, `200 { answered, choice }` or `200 { retry }` while a question is open), `GET /conversations/:id/events` (server-sent events from an offset: `turn-start`, `text-delta`, `ui`, `visual`, `tool`, `ask`, `ask-retry`, `ask-closed`, `notice`, `turn-end`), `POST /conversations/:id/answers/:askId` (`{ choice }`) and `POST /conversations/:id/abort`. Everything is stored in one SQLite file in the data folder.
- **Who may call**: requests must name `127.0.0.1` or `localhost` as the host, a page's request must come from an allowed origin (the desktop app's `tauri://localhost`), and clients send the token the wrapper writes to `client-token` in the data folder (readable only by you). The MCP server and the hooks take per-session tokens instead.
- **The jarvis MCP server** (`/mcp`): `show_ui` (the blocks in [src/ui/blocks.ts](src/ui/blocks.ts)) and `show_visual` (a free-form visual, below). Claude Code uses them without asking.

| Variable | Default |
| --- | --- |
| `JARVIS_PORT` | `8790` |
| `JARVIS_DATA_DIR` | `~/Library/Application Support/Jarvis` |
| `JARVIS_CLAUDE_CONFIG_DIR` | `<data folder>/claude` |
| `JARVIS_WORKDIR` | `~/Jarvis` (the folder Claude Code works in) |
| `JARVIS_CLAUDE_BIN` | `claude` |
| `JARVIS_CLAUDE_MODEL` | Claude Code's own default |
| `JARVIS_PLUGIN_DIRS` | none (`:`-separated) |
| `JARVIS_ASK_TIMEOUT_SECONDS` | `120` (per question) |
| `JARVIS_CLAUDE_PERMISSION_MODE` | `default` (`auto` lets Claude Code's classifier decide; `acceptEdits`) |
| `TYPESAFE_API_KEY` | unset: Jev is off and only the word lists read answers |
| `JARVIS_ALLOWED_ORIGINS` | none besides the desktop app's (`,`-separated) |

## The desktop app (Tauri)

A small window that stays on top of the Mac's other windows: the conversation, the questions Jarvis asks (answered by a click, or by words in the box or the voice), notices such as a sign-in or a blocked step, and the visuals Jarvis draws. It is a [Tauri 2](https://tauri.app/) app: the page is [app/](app/), the native side [src-tauri/](src-tauri/).

```bash
pnpm desktop         # development: Vite on 127.0.0.1:1420 and the window
pnpm desktop:build   # Jarvis.app in src-tauri/target/release/bundle/macos/
```

- **The wrapper**: when nothing listens on `127.0.0.1:<JARVIS_PORT>`, the app starts `node wrapper/main.ts` in this repository (or `JARVIS_REPO`) with Node from `JARVIS_NODE`, mise or Homebrew, writes its output to `wrapper.log` in the data folder, and stops it on quit. A wrapper you started yourself is used as it is; while developing, start it with `JARVIS_ALLOWED_ORIGINS=http://127.0.0.1:1420`.
- **The token**: the app's native side reads `client-token` from the data folder and hands it to the page, which keeps it in memory only.
- **What hooks raise is prebuilt**: permission requests, Claude's questions, auto mode's blocks, errors, limits and sign-in come with fixed cards ([app/AskCard.tsx](app/AskCard.tsx), [app/NoticeCard.tsx](app/NoticeCard.tsx)) and show at once; no model is asked to draw them. Links open in the browser only for Claude's own sign-in hosts.
- **Visuals Jarvis draws**: when you ask to be shown something, Jarvis can call `show_visual` with its own HTML and scripts (SVG, canvas, animation). [UI SDK](https://ui-sdk.dev) (`window.UI`), React (`window.React`, `window.render`) and [htm](https://github.com/developit/htm) (`window.html`, JSX without a build) are loaded first, to use or not ([app/visual-runtime.ts](app/visual-runtime.ts)). The visual runs in a sandboxed frame with an opaque origin, served by the app's own `visual:` scheme. Its policy blocks fetch, connections, frames and forms, and the frame turns off WebRTC and DNS prefetching before the visual runs, since the policy does not cover them in WebKit. It cannot reach the page, the token, the wrapper or your files, and the page's `frame-src` keeps it from navigating elsewhere. This makes sending data out hard, not impossible: the wall is no stronger than WebKit under it.

## Voice (prototype)

[voice/](voice) lets you talk to Jarvis on a Mac. It is a small Python app on [Pipecat](https://github.com/pipecat-ai/pipecat) that sits in front of the running jarvish: what you say is transcribed on the Mac, sent to the same `/agents/jarvis/<conversation>` route the chat UI uses, and Jarvis's answer is read aloud. It needs no API key of its own.

```
Browser tab (mic, speakers, echo cancelling) ──WebRTC──▶ voice/bot.py
  Silero VAD + Smart Turn v3 ─▶ MLX Whisper (Japanese) ─▶ quiet gate ─▶ Jarvis (HTTP to pnpm dev) ─▶ AivisSpeech (or macOS say)
```

- **Always listening** while the tab is connected. Speak whenever you like; Smart Turn decides when you have finished.
- **Barge in**: speaking while Jarvis talks stops its voice, and the answer it was still writing is aborted.
- **Quiet mode**: say 「黙って」 (or 「静かに」「ストップ」). Jarvis stops and stays quiet, and what you say meanwhile is not sent. Call it by name (「ジャービス、…」) to bring it back; that sentence is answered. The words are fixed lists in [voice/jarvis_voice/quiet.py](voice/jarvis_voice/quiet.py).
- **Read along**: the voice uses the conversation `voice`, so http://localhost:5173/?c=voice shows it, UI pieces included.

Why these parts: MLX Whisper (large-v3-turbo) and [AivisSpeech](https://aivis-project.com/speech/) run on the Mac, are free, and handle Japanese; AivisSpeech sounds far more natural than macOS's `say`, which is kept as the fallback while AivisSpeech is not running. Pipecat's own local voices (Kokoro, Piper) are weak at Japanese and Pipecat has no AivisSpeech service, so [voice/jarvis_voice/aivis_tts.py](voice/jarvis_voice/aivis_tts.py) calls its HTTP API. The browser tab is used instead of local audio because it cancels the echo of Jarvis's own voice, which would otherwise interrupt it.

To run it on an Apple Silicon Mac:

1. Start jarvish (`pnpm dev`, see [Getting started](#getting-started-local)).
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

4. Open http://localhost:7860/client, allow the microphone and connect. The first run downloads the Whisper model (about 1.6 GB), so the first answer is slow.

The voice is set in `.env`:

- `AIVIS_SPEAKER`: a style id, a speaker name or `speaker/style` from the list above. Empty uses the first installed voice.
- `VOICE_SPEED`: how fast Jarvis talks, 1.0 being the voice's own pace (0.5 to 2.0). It is 1.2 by default.
- If AivisSpeech is not running, or the voice is not installed, each sentence is read with `say` instead, and the log says why. AivisSpeech is tried again for the next sentence, so opening the app is enough. `say` follows `VOICE_SPEED` unless `SAY_RATE` is set, and `SAY_VOICE` picks its voice (System Settings > Accessibility > Spoken Content > System voice > Manage Voices adds better ones; `say -v '?'` lists them). `TTS_ENGINE=say` uses `say` alone.

`VOICE_BRAIN=echo` in `.env` repeats what it heard instead of asking Jarvis, to check the microphone, transcription and speech without jarvish. Jarvis's default model thinks before it answers, so spoken replies come after a pause; a faster model or a lower thinking level can be set with `update_settings`. If Jarvis keeps interrupting itself, use headphones.

`uv run pytest` and `uv run ruff check .` check it; CI runs them on Linux. The audio path itself (microphone, MLX Whisper, AivisSpeech, `say`) runs only on a Mac and is not tested in CI.

## Secrets

Values never go in the repository. The owner sets them.

| Name | Needed when | Production | Local |
| --- | --- | --- | --- |
| `ANTHROPIC_API_KEY` | using the default model (Claude) | `pnpm exec wrangler secret put ANTHROPIC_API_KEY` | `.dev.vars` |
| `OPENAI_API_KEY` | switching to an openai model | `pnpm exec wrangler secret put OPENAI_API_KEY` | `.dev.vars` |
| `GEMINI_API_KEY` | switching to a google model | `pnpm exec wrangler secret put GEMINI_API_KEY` | `.dev.vars` |

`.dev.vars` is gitignored. Switching to a model whose provider has no key makes that message fail.

## Deploying (not done yet)

Nothing is deployed and no DNS exists yet. [wrangler.jsonc](wrangler.jsonc) only names the domain `jarvish.wwwyo.dev` and the Access team domain. To publish, run these on the owner's Mac, in order.

1. Create a Cloudflare Access self-hosted application, using the reusable policy "Cloudflare account members".

   ```bash
   cf zero-trust access applications create --body '{
     "name": "jarvish",
     "type": "self_hosted",
     "domain": "jarvish.wwwyo.dev",
     "destinations": [{ "type": "public", "uri": "jarvish.wwwyo.dev" }],
     "policies": [{ "id": "<policy id of Cloudflare account members>", "precedence": 1 }],
     "session_duration": "24h",
     "app_launcher_visible": false
   }'
   ```

2. Put the returned `aud` into `vars.ACCESS_AUD` in [wrangler.jsonc](wrangler.jsonc) and commit it. While it is empty, the Worker refuses every request to `/agents/*` and `/mcp` with 403 (the UI itself still loads).
3. Set `ANTHROPIC_API_KEY` with `wrangler secret put`.
4. Check that Worker Loader (beta) is available on the account. The workspace shell needs it; without it the workspace does not work.
5. Check with `pnpm build && pnpm exec wrangler deploy --dry-run`, then deploy with `pnpm exec wrangler deploy` (the deploy creates the custom domain's DNS record).

`/mcp` is behind Access too, so changing settings from anything other than a browser (an MCP client such as Claude) needs an Access service token. That is not set up yet.

## License

[MIT](LICENSE). The logo's wordmark is outlined from [Inter](https://github.com/rsms/inter) under the [SIL Open Font License](assets/logo/OFL-Inter.txt).
