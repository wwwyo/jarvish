# jarvish

jarvish runs Jarvis, a personal AI for one owner. What it does, how to try it and where keys go: [README.md](README.md).

## Story

The owner says whatever comes to mind to Jarvis on their Mac, by typing or by voice, and decides the next step from the answer and the frames it returns.

Core actions:

- Write or talk to Jarvis and get back text and frames — daily, many times
- Answer Jarvis's questions (allow a step, pick an option) by click or by voice — whenever it asks

## Directory structure

```
jarvish/
├── app/                 Desktop app pages (React + @ui-sdk/react), shown by src-tauri/: the panel, a space per subject (a window each: a canvas with its frames behind), the list of spaces at the left edge, the inbox (what waits for you: questions, missed questions, tasks put off) at the right edge, the settings window (with the schedules' week) and debug mode's transcription test and list of work; talks to wrapper/
├── src-tauri/           Desktop app's native side (Tauri 2, Rust): the window, the token, starting wrapper/, the panel's listening (hearing/), typing what the owner says into the focused field of another app, and in a terminal reading its screen and pressing Backspace there (dictation.rs), the space window under the pointer when the owner finishes speaking (pointing.rs), what the owner meant in another app then and reading it for `screen_look` (seeing.rs), where the pointer is over a window that is not in front, so hover works there too (hover.rs), and whether files are being dragged anywhere, so the panel catches them below the notch too (carrying.rs)
├── wrapper/             Jarvis on the owner's Mac (Node; in the app, one executable built with Bun from bin.ts): conversation API on 127.0.0.1, Claude Code through the Agent SDK, the jarvis MCP server (UI, frames and their UI SDK agent bridge; in debug mode, debug.ts's tools for working on Jarvis itself)
│   ├── claude-code/     The Claude Code harness: the Agent SDK's query with hook callbacks, permission questions; a PTY only for signing in
│   ├── memory/          The memory: MEMORY.md, facts, the raw log, dreaming (each day at the hour the owner picks, and the files or folders the owner asks Jarvis to bring in), its MCP tools and /memory routes
│   ├── pi/              The Pi harness (JARVIS_HARNESS=pi): pi-agent-core in process, the wrapper's MCP tools
│   └── control/         Tools for the Mac: agent-desktop, the user's Chrome through Jarvis's extension (its line in, its native host, registering that host), `open`, and the allow/ask/deny policy
├── extension/           Jarvis's Chrome extension (Manifest V3, no dependencies): reads tabs, works Jarvis's tab with the debugger only while acting, calls pages' WebMCP tools, and takes commands only from its native host (the wrapper's executable); built by scripts/extension.ts into dist/extension, which the wrapper copies into its data folder for the owner to load
├── design.md            The app's tokens (colors, type, spacing, glass): app/styles.css opens with its CSS blocks word for word, and every other color in it is one of them (test/app/styles.test.ts)
├── .agents/skills/      Skills for agents working here; those Jarvis ships go in with the owner's skills (wrapper/shipped-skills.ts)
├── scripts/sidecars.ts  What Jarvis.app ships beside its program (src-tauri/binaries/): the wrapper as one executable (bun build --compile, the built extension inside) and agent-desktop
├── scripts/signing.ts   bun run signing:setup: a certificate of the owner's own in the login keychain (run on the Mac by the owner), so scripts/desktop-build.ts signs every build the same way and macOS keeps Accessibility and the microphone
├── scripts/desktop-restart.ts  bun run desktop:restart: pull main, install, build, quit the running Jarvis, open the new one or put the previous one back (Mac); debug_restart runs it with --detach
├── src/ui/frame.ts     Shape of frames (frame_add), shared by wrapper/ and app/
├── src/chrome.ts        The messages between the wrapper and Jarvis's Chrome extension, shared by wrapper/ and extension/
├── src/inbox.ts         The inbox's items and their order (what waits for the owner), shared by wrapper/ and app/
├── src/edge-card.ts     The card shown beside the right edge's list, and what the owner looks at when they speak (that card and the space in sight), shared by wrapper/ and app/
├── src/pointed.ts       What the pointer was on when the owner finished speaking (a space's frame and the UI SDK parts under it), shared by wrapper/ and app/
├── src/seen.ts          The other app the owner meant when they finished speaking, and what screen_look read there (text or a picture), shared by wrapper/ and app/
├── src/schedule.ts      Schedules (once or on weekdays at a time) and when they come due, shared by wrapper/ and app/
├── src/commands.ts      The dictation commands the owner keeps (the built-in send, and a page, an app or a line of text to type) and the check of the list, shared by wrapper/ and app/
├── src/field.ts         The text field another app has focused, which Jarvis reads and rewrites whole through the panel (field_read, field_replace), shared by wrapper/ and app/
├── src/images.ts        Images the owner pastes or drops into the panel (kinds, sizes, the thumbnail kept in the conversation), shared by wrapper/ and app/
├── src/links.ts         Links in Jarvis's answers: the kept `[words](https://…)` form and bare addresses, shared by wrapper/ and app/
├── src/language.ts      The languages the owner can pick (the Mac's until they pick one), shared by wrapper/ and app/
├── src/permission-mode.ts  Claude Code's permission modes the owner can pick (auto by default), shared by wrapper/ and app/
├── src/idle.ts          The minutes of silence before a new conversation the owner can pick (30 by default, 0 never), shared by wrapper/ and app/
├── src/app-settings.ts  The settings whose values live in the app (transcription model, opening at login) and the panel's calls for them, shared by wrapper/ and app/
├── src/storage-keys.ts  The keys the app keeps in its webview storage (app/storage.ts), shared by app/ and wrapper/setting-reach.ts
├── lint/                oxlint's own rules for this repository (jarvish/no-comments, jarvish/local-storage), one plugin in lint/jarvish.ts
├── test/                Vitest unit tests (Node); test/wrapper/ for wrapper/, test/app/ for app/
├── hearing/             Rust library: VAD, end of turn, transcription engines and their model downloads (no dependency on the rest)
├── fluid/               FluidAudio's worker (Swift, Apple silicon): Cohere Transcribe 2.0 on Core ML, speaking speech.cpp's worker protocol, shipped beside the app by scripts/sidecars.ts
└── assets/logo/         Logo, symbol and wordmark SVGs (light and dark)
```

## Setup

Tools are managed with mise.

```bash
mise install
bun install
bun run wrapper                  # Jarvis on 127.0.0.1:8790 (uses the owner's own Claude Code login)
bun run desktop                  # the desktop app in development
bun run check                    # oxlint + bun fmt check; bun run format writes fixes
bun run typecheck
bun run test
bun run build
bun run desktop:build            # Jarvis.app (Mac): bun run sidecars, then tauri build with the wrapper built in
bun run desktop:restart          # on the Mac: pull main, install, build, quit Jarvis and open the new one
bun run signing:setup            # once, on the Mac, by the owner: the certificate every build is signed with
```

- Bun is the package manager and runs the scripts; the wrapper and the tests run on Node. Always `bun run test` and `bun run build`: `bun test` and `bun build` are Bun's own runner and bundler.
- `wrapper/` runs on plain Node with type stripping (`bun run wrapper`, no build) and has its own `tsconfig.wrapper.json` (erasable syntax only). The app ships it as one executable built with Bun (`bun run sidecars`, [scripts/sidecars.ts](scripts/sidecars.ts)), so the wrapper's code runs on both: anything Node-only (a native add-on such as node-pty) gets a Bun path too (`wrapper/claude-code/pty.ts`), files it reads from the repository go through `ROOT` in `wrapper/bundled.ts` and are listed in the build, and a program it runs beside it ships as a sidecar (Claude Code from the Agent SDK's package, `wrapper/claude-code/program.ts`). Check a change there with `bun run sidecars` and the executable in `src-tauri/binaries/` (it builds on Linux too). Its tests fake the Agent SDK's `query` and the terminal; they never start a real `claude`. `@lydell/node-pty` ships prebuilt binaries, so it needs no install script.
- `app/` builds with `bun run app:build` (the frame runtime first, then the page into `dist/app`) and has its own `tsconfig.app.json`; `extension/` builds with `bun run extension:build` (part of `bun run build`) and has its own `tsconfig.extension.json`. `src-tauri/` needs Rust (`cargo test`, `cargo clippy -- -D warnings`, `cargo fmt --check` in `src-tauri/`); its crates are exact-pinned with the same 7-day cooldown. On Linux it also needs WebKitGTK (see the `desktop` job in `.github/workflows/ci.yml`).
- `hearing/` is a standalone Rust crate: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` (also with `--features onnx,coreml,speech-cpp` for clippy and, after `scripts/fetch-test-assets.sh`, `cargo test --features onnx`). Same exact pins and 7-day cooldown.
- Dependencies are exact-pinned with a 7-day cooldown (`exact`, `minimumReleaseAge` in `bunfig.toml`).
- Only esbuild (`trustedDependencies` in `package.json`) may run install scripts.
- No comments in code: `jarvish/no-comments` ([lint/no-comments.ts](lint/no-comments.ts)) warns on each one, and warnings fail `bun run lint`. Say it with a name, a type, a test or a lint rule; the rare comment code cannot replace (a quirk of something outside this repository) stays, with `// oxlint-disable-next-line jarvish/no-comments` above it (`/* oxlint-disable jarvish/no-comments */` and `/* oxlint-enable jarvish/no-comments */` around several lines). Rust, CSS and YAML are not linted for it.
- Lint is oxlint (`.oxlintrc.json`); formatting is `bun fmt` (`[fmt]` in `bunfig.toml`), which leaves Markdown, YAML and TOML as written.

## Rules

- **Know only this repository.** Docs describe what jarvish is and how to run it. Do not describe or link to the wider Jarvis plan, other repositories, or business matters; those may point here, never the other way.
- **Never handle secret values.** No keys in the repository, logs or tool output. Write only names and places (environment variables the owner sets).
- **Anything published, deployed or put on DNS is changed by the owner.** Agents write the steps.
- **Keep the memory rules intact.** They live in `wrapper/memory/memory.ts`: the raw log is append-only and nothing is deleted, forgetting is only by overwriting, facts carry no strength or use count (a search lists them newest first), every fact cites its raw log lines or an imported document (`import:<folder>/<path>`, no copy kept; what the user says outweighs it), facts are one of three kinds (semantic, episodic, procedural) and hold only what is particular to the user, and MEMORY.md holds at most 8,000 characters. Facts are written only by dreaming ([wrapper/memory/dreamer.ts](wrapper/memory/dreamer.ts)), never by a conversation tool.
- **Outside MCP servers are the owner's.** Jarvis adds, changes or removes one only when the owner asks (in `wrapper/extensions.ts`, `mcp_server_set` adds or changes one after its card and `mcp_server_remove` removes one; or the settings window through `wrapper/settings.ts`), and an agent working here never adds one. The wrapper's Claude Code gets the wrapper's own MCP server, the owner's servers and those the owner's plugins bring, nothing else (`strictMcpConfig`; `mcpConfig` in `wrapper/claude-code/harness.ts`). Jarvis never writes to the owner's other AI tools' settings.
- **Keep Jarvis's Claude Code apart from the owner's setup.** It shares only the owner's login (their own `CLAUDE_CONFIG_DIR`): `settingSources: ['project']` (Jarvis's work folder), `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`, `strictMcpConfig`, `ENABLE_CLAUDEAI_MCP_SERVERS=false`, skills in the work folder, plugins only those the owner picks or ticks in the first-run steps or the settings window, or allows on the card when Jarvis's `setting_set` asks (the owner's own installed ones are read, never written), and no API-key variables in its environment. It runs on the owner's subscription by default, for the owner only. When the owner picks an Anthropic API key (in the first-run steps or the settings window), the key is kept only in the macOS Keychain on their Mac, never in the repository, logs, the wrapper's files or any settings JSON; Claude Code reads it itself through `apiKeyHelper` (a `security` command, no value) only while that choice holds. Agents never handle the key's value, and no test or fixture holds a real key.
- **Jarvis runs no commands; work sessions run theirs in the sandbox.** The conversation's Claude Code gets no tool that runs a command (`COMMAND_TOOLS` in `wrapper/claude-code/harness.ts` are disallowed unless the harness is started with `commands`, which only work sessions are). Claude Code runs every work session's command in its sandbox (`wrapper/claude-code/sandbox.ts`): reads and writes only in the work folder (the home and the wrapper's data folder hidden; the file tools held to it too), every variable that may hold a secret unset, and the network closed but for the hosts the owner allowed (`strictAllowlist`, kept by `Setup`, added only on the card or in the settings window, seen there and removed there or by Jarvis's `allowed_remove`). Debug mode opens only the checkout and the app's logs to reading. A command that asks to run outside the sandbox asks on the card in every permission mode, unless the owner always allowed that line or its leading words (kept by `Setup`, checked by Jarvis's `PreToolUse` hook, never written to Claude Code's allow rules or `excludedCommands`). A short table in `wrapper/claude-code/outside-commands.ts` (deleting `/` or the home folder, erasing a disk) is denied whatever is allowed.
- **Jarvis reaches every setting.** Each value the owner changes in the settings window or the first-run steps is a key of the ledger in `wrapper/setting-ledger.ts`, which the window (`PUT /settings/:key`) and Jarvis's `setting_set` both write, and `settings_read` shows; a key that can open or widen what Jarvis may do asks on the card both ways. The values that live in the app (`src/app-settings.ts`: transcription model, opening at login) go through `APP_SETTINGS` in `app/settings.ts`, which the window writes, and Jarvis reaches them by asking the panel (`wrapper/app-calls.ts`). Every other write route, every native command in `src-tauri/src/main.rs` and every key the app keeps in its storage has a row in `wrapper/setting-reach.ts`: the tool that reaches it, the setting it is, or why it is not a setting. `test/wrapper/setting-reach.test.ts` fails when one has no row, a row is stale or a named tool is missing.
- **The app keeps what it stores in one place.** Only `app/storage.ts` touches `localStorage`, under the keys of `src/storage-keys.ts`; `jarvish/local-storage` ([lint/local-storage.ts](lint/local-storage.ts)) fails anywhere else in `app/`.
- **Every step on the Mac passes the policy.** Desktop and browser tools go through `Control.gate` in `wrapper/control/tools.ts` (allow, ask on the card, or deny); a page's or tool's own hints never skip it. Jarvis's Chrome extension acts only on Jarvis's tab and only on the wrapper's command; reading the tab the owner has in front is its own step (`read_tab`, asked on the card by default). No screenshots but one: `screen_look`'s picture of what the owner pointed at in another app as they finished speaking (`src-tauri/src/seeing.rs`, which needs macOS's Screen Recording permission; its text read needs only Accessibility, never reads a password field or Jarvis's own windows, and leaves the clipboard as it was). No traces or logs from the CLIs, and their versions stay pinned. Debug mode's tools (`wrapper/debug.ts`) exist only while the owner has switched it on in the settings window, or allowed it on the card when Jarvis's `setting_set` asks, and that switch is their permission to read Jarvis's logs, run the checkout's `bun run` checks and run `debug_restart` without a card, as the Debug section's Restart button does.
- **Keep the wrapper's checks.** It listens on `127.0.0.1` only and checks the Host, the Origin and a token on every request. The one exception is the listener a sign-in to an MCP server opens for its browser (`wrapper/mcp-oauth.ts`): on `127.0.0.1` only, for one sign-in, it answers only `GET /callback` with its own Host and that sign-in's one-time `state`, and closes once answered or after 5 minutes. What a sign-in grants is kept only in the macOS Keychain (`jarvish.mcp-oauth`); the server's entry holds only `signedInAt`. Jarvis's Chrome extension reaches the wrapper through its native host over one Unix socket (`control/chrome.sock` in the data folder), which only the owner's user can open.
- **Keep frames isolated.** A frame Jarvis draws runs in the app's sandboxed `frame:` iframe with no network, connections, nested frames or forms, and never reaches the page, the token or the wrapper. Its only line out is `postMessage` to the page, whose messages the page checks for shape and passes on as data (UI SDK agent calls and changes, `jarvis.say`, and `fetch`, which the wrapper sends only to the frame's declared hosts over https, after the card (a read the owner always allowed for that frame and host skips it), with `${NAME}` filled in and its value kept out of the answer).
- **Where what the model reads goes.** What code can check is checked by the tool (its schema, its error and result words), never asked in words. A tool's description says what it does in a phrase, and an argument's only what its name leaves out (`test/wrapper/mcp.test.ts` caps both). The jarvis MCP server's instructions (`wrapper/server-instructions.ts`) say what the server is and the few rules that must fire without being looked up (when to show, react, read the screen, ask about a word). How to use a group of tools goes in a shipped skill (jarvis-screen, jarvis-mac, jarvis-memory, jarvis-settings), read only when needed. What holds whatever tools Jarvis has goes in `wrapper/instructions.ts`.
- Docs are in English, and so is everything the model reads: Jarvis's built-in instructions (`wrapper/instructions.ts`), the jarvis MCP server's instructions (`wrapper/server-instructions.ts`), tool descriptions and results, and the SOUL.md starter. They call the person "the user". What the owner reads follows the language picked in the settings window (English or Japanese; until the owner picks one, the Mac's language, English when it is neither): the app's words live in `app/i18n/`, the words the wrapper writes for the owner (cards, notices, step labels, settings answers) in `wrapper/words/`, and Jarvis replies in that language, never one guessed from what the owner says.

## Tech stack

- Wrapper: Node 26 (`node:sqlite`, type stripping), in the app Bun's `--compile` (Bun's own terminal for signing Claude Code in), Hono with `@hono/node-server`, `@lydell/node-pty`, the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`, its own Claude Code program, hook callbacks, `canUseTool`), Pi (`@earendil-works/pi-agent-core`, `@earendil-works/pi-ai`), agent-desktop (a CLI, run with `--json`-style answers), Jarvis's Chrome extension through native messaging
- Desktop app: Tauri 2 (Rust), React 19, [vercel-labs/ui](https://github.com/vercel-labs/ui) (`@ui-sdk/react`, `@ui-sdk/core`), Lucide icons (`lucide-react`), Vite 8, Excalidraw (`@excalidraw/excalidraw`) as a space's canvas, `@ui-sdk/web` (web components) in frames
- Chrome extension: Manifest V3 in TypeScript, built with Bun, native messaging to the wrapper's executable, `chrome.debugger` (CDP 1.3) for input, WebMCP (`document.modelContext`)
- MCP: `@modelcontextprotocol/sdk` (Streamable HTTP, stateless, JSON responses), input schemas and every other check in zod (the frames' shape too)
- Voice in Rust: ONNX Runtime through `ort` (loaded at run time), speech.cpp's `speech worker` as a separate process (Haas, Parakeet), FluidAudio in `fluid worker`, a Swift program of the same protocol (Cohere Transcribe 2.0, for comparing in the transcription test), realfft
- oxlint (lint), `bun fmt` (format), Vitest (unit)

## Skills

Skills live in `.agents/skills/<name>/SKILL.md` (`.claude/skills/<name>` links to each). Those named in `SHIPPED_SKILL_NAMES` (`wrapper/shipped-skills.ts`) also ship with Jarvis: the wrapper puts them with the owner's skills (listed in the settings window, theirs to remove or rewrite) and brings a new copy at start while the owner has not rewritten it.

- jarvis-screen, jarvis-mac, jarvis-memory, jarvis-settings: how Jarvis uses its own tools (the screen and its spaces; the Mac and web pages; the long-term memory; MCP servers, plugins, skills, the speech vocabulary and the hosts commands may reach). Shipped.
- ui-sdk: UI SDK (`@ui-sdk/web` for frames, `@ui-sdk/react` for app/, `@ui-sdk/core`) components, their parts and props, styling and the agent bridge, for app/, frames and web apps Jarvis builds. Written for the installed version (beta; changes between versions): when the version changes, update the skill from the installed docs and types (`test/wrapper/shipped-skills.test.ts` checks the version and the frame's components). Shipped.
