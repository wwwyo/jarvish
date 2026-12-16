# jarvish

jarvish runs Meow, a personal AI for one owner. What it does, how to try it and where keys go: [README.md](README.md).

## Story

The owner says whatever comes to mind to Meow on their Mac, by typing or by voice, and decides the next step from the answer and the frames it returns.

Core actions:

- Write or talk to Meow and get back text and frames — daily, many times
- Answer Meow's questions (allow a step, pick an option) by click or by voice — whenever it asks

## Directory structure

```
jarvish/
├── apps/
│   ├── desktop/         The desktop app (Tauri 2), built with Vite from apps/desktop/
│   │   ├── app/         Its pages (React + @ui-sdk/react): the panel (each reply's card under the notch and the conversation when the notch opens, with the frames Meow drew under its reply), the inbox (what waits for you: questions and tasks put off) at the right edge, the settings window and debug mode's transcription test and list of work; talks to apps/server/
│   │   ├── src-tauri/   Its native side (Rust): the window, the token, starting apps/server/, the panel's listening (packages/hearing/), typing what the owner says while holding the dictation key (holding.rs) into whatever another app has focused, and a command's send key or text there (dictation.rs), where the pointer was when the owner finishes speaking, nothing when it is on a window of Meow's own (pointing.rs), where the pointer is over a window that is not in front, so hover works there too (hover.rs), whether files are being dragged anywhere, so the panel catches them below the notch too (carrying.rs), and opening at login (login.rs)
│   │   └── test/        Vitest for app/
│   ├── server/          Meow's server on the owner's Mac (Node; in the app, one executable built with Bun from bin.ts): conversation API on 127.0.0.1, Claude Code through the Agent SDK, Meow's own MCP servers, one for each role at `/mcp/<role>` (`ROLES` in control/control.ts: conversation, screen with the frames under the reply, mac, memory, settings, and in debug mode debug with debug.ts's tools for working on Meow itself), and the owner's MCP servers for Pi (owner-servers.ts); tests in test/
│   │   ├── claude-code/ The Claude Code adapter: the Agent SDK's query with hook callbacks (PreToolUse runs the control), permission questions; a PTY only for signing in
│   │   ├── memory/      The memory: MEMORY.md, facts, the raw log, dreaming (each day at the hour the owner picks, and the files or folders the owner asks Meow to bring in), its MCP tools and /memory routes
│   │   ├── pi/          The Pi adapter (MEOW_HARNESS=pi): pi-agent-core in process, Meow's own MCP servers' tools and the owner's, the control in beforeToolCall
│   │   └── control/     The control (control.ts: allow, ask on the card or deny every MCP tool call, run in the adapters' hooks) and tools for the Mac: Cua Driver (apps, windows and the user's own Chrome, run as an MCP server over stdio), `open`, and the allow/ask/deny policy
│   └── fluid/           FluidAudio's worker (Swift, Apple silicon): Cohere Transcribe 2.0 on Core ML, speaking speech.cpp's worker protocol, shipped beside the app by scripts/sidecars.ts
├── packages/
│   ├── shared/          @meow/shared: what apps/server/ and apps/desktop/ both use, in src/ (below)
│   └── hearing/         Rust library: VAD, end of turn, transcription engines and their model downloads (no dependency on the rest)
├── packages/shared/src/
│   ├── action.ts        A card's answers and form fields, and the check of a form's values
│   ├── ui/frame.ts      Shape of frames (frame_add)
│   ├── inbox.ts         The inbox's items and their order (what waits for the owner)
│   ├── edge-card.ts     The card shown beside the right edge's list, and what the owner looks at when they speak (that card and where the pointer was)
│   ├── commands.ts      The dictation commands the owner keeps (the built-in send, and a page, an app or a line of text to type) and the check of the list
│   ├── command-model.ts The models that judge dictated words and unclear spoken answers, and the secret each one's key is kept under
│   ├── field.ts         The text field another app has focused, which Meow reads and rewrites whole through the panel (field_read, field_replace)
│   ├── images.ts        Images the owner pastes or drops into the panel (kinds, sizes, the thumbnail kept in the conversation)
│   ├── links.ts         Links in Meow's answers: the kept `[words](https://…)` form and bare addresses
│   ├── turn-from.ts     Where a turn came from, and whether the owner said it (saidByUser)
│   ├── language.ts      The languages the owner can pick (the Mac's until they pick one)
│   ├── permission-mode.ts  Claude Code's permission modes the owner can pick (auto by default)
│   ├── app-settings.ts  The settings whose values live in the app (transcription model, opening at login) and the panel's calls for them
│   ├── storage-keys.ts  The keys the app keeps in its webview storage (apps/desktop/app/storage.ts)
│   └── desktop.json     The app's name and id, and where its data lives
├── design.md            The app's tokens (colors, type, spacing, glass): apps/desktop/app/styles.css opens with its CSS blocks word for word, and every other color in it is one of them (apps/desktop/test/styles.test.ts)
├── .agents/skills/      Skills for agents working here; those Meow ships go in with the owner's skills (apps/server/shipped-skills.ts)
├── scripts/sidecars.ts  What Meow.app ships beside its program (apps/desktop/src-tauri/binaries/): the server as one executable, meow-server (bun build --compile), Claude Code, Cua Driver (downloaded at a pinned version and checked against its SHA-256), speech.cpp and FluidAudio's worker
├── scripts/signing.ts   bun run signing:setup: a certificate of the owner's own in the login keychain (run on the Mac by the owner), so scripts/desktop-build.ts signs every build the same way and macOS keeps Accessibility and the microphone
├── scripts/desktop-restart.ts  bun run desktop:restart: pull main, install, build, quit the running Meow, open the new one or put the previous one back (Mac); debug_restart runs it with --detach
├── lint/                oxlint's own rules for this repository (jarvish/no-comments, jarvish/local-storage, jarvish/workspace-imports), one plugin in lint/jarvish.ts
├── test/                Vitest for the repository as a whole (pins, scripts, lint rules)
└── assets/logo/         Logo, symbol and wordmark SVGs (light and dark)
```

Code moves into packages/ only when more than one app uses it now. Apps use packages and never the other way, and apps meet only at run time (a process, 127.0.0.1 HTTP, a worker's protocol), so one app imports another's types alone: `jarvish/workspace-imports` ([lint/workspace-imports.ts](lint/workspace-imports.ts)) fails otherwise.

## Setup

Tools are managed with mise.

```bash
mise install
bun install
bun run server                   # Meow on 127.0.0.1:8790 (uses the owner's own Claude Code login)
bun run desktop                  # the desktop app in development
bun run check                    # oxlint + bun fmt check; bun run format writes fixes
bun run typecheck
bun run test
bun run build
bun run desktop:build            # Meow.app (Mac): bun run sidecars, then tauri build with the server built in
bun run desktop:restart          # on the Mac: pull main, install, build, quit Meow and open the new one
bun run signing:setup            # once, on the Mac, by the owner: the certificate every build is signed with
```

- Bun is the package manager and runs the scripts; the server and the tests run on Node. Always `bun run test` and `bun run build`: `bun test` and `bun build` are Bun's own runner and bundler.
- `apps/server/` runs on plain Node with type stripping (`bun run server`, no build) and has its own `tsconfig.json` (erasable syntax only). The app ships it as one executable built with Bun (`bun run sidecars`, [scripts/sidecars.ts](scripts/sidecars.ts)), so the server's code runs on both: anything Node-only (a native add-on such as node-pty) gets a Bun path too (`apps/server/claude-code/pty.ts`), files it reads from the repository go through `ROOT` in `apps/server/bundled.ts` and are listed in the build, and a program it runs beside it ships as a sidecar (Claude Code from the Agent SDK's package, `apps/server/claude-code/program.ts`). Check a change there with `bun run sidecars` and the executable in `apps/desktop/src-tauri/binaries/` (it builds on Linux too). Its tests fake the Agent SDK's `query` and the terminal; they never start a real `claude`. `@lydell/node-pty` ships prebuilt binaries, so it needs no install script.
- `apps/desktop/` builds with `bun run app:build` (the frame runtime first, then the page into `apps/desktop/dist/app`) and has its own `tsconfig.json`. Its `src-tauri/` needs Rust (`cargo test`, `cargo clippy -- -D warnings`, `cargo fmt --check` in `apps/desktop/src-tauri/`); its crates are exact-pinned with the same 7-day cooldown. On Linux it also needs WebKitGTK (see the `desktop` job in `.github/workflows/ci.yml`).
- `packages/hearing/` is a standalone Rust crate: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test` (also with `--features onnx,coreml,speech-cpp` for clippy and, after `packages/hearing/scripts/fetch-test-assets.sh`, `cargo test --features onnx`). Same exact pins and 7-day cooldown.
- Bun workspaces: `apps/server` (`@meow/server`), `apps/desktop` (`@meow/desktop`) and `packages/shared` (`@meow/shared`), imported by file, as in `@meow/shared/links.ts`.
- Dependencies are exact-pinned with a 7-day cooldown (`exact`, `minimumReleaseAge` in `bunfig.toml`).
- Only esbuild (`trustedDependencies` in `package.json`) may run install scripts.
- No comments in code: `jarvish/no-comments` ([lint/no-comments.ts](lint/no-comments.ts)) warns on each one, and warnings fail `bun run lint`. Say it with a name, a type, a test or a lint rule; the rare comment code cannot replace (a quirk of something outside this repository) stays, with `// oxlint-disable-next-line jarvish/no-comments` above it (`/* oxlint-disable jarvish/no-comments */` and `/* oxlint-enable jarvish/no-comments */` around several lines). Rust, CSS and YAML are not linted for it.
- Lint is oxlint (`.oxlintrc.json`); formatting is `bun fmt` (`[fmt]` in `bunfig.toml`), which leaves Markdown, YAML and TOML as written.

## Rules

- **Know only this repository.** Docs describe what jarvish is and how to run it. Do not describe or link to the wider Meow plan, other repositories, or business matters; those may point here, never the other way.
- **Never handle secret values.** No keys in the repository, logs or tool output. Write only names and places (environment variables the owner sets).
- **Anything published, deployed or put on DNS is changed by the owner.** Agents write the steps.
- **Keep the memory rules intact.** They live in `apps/server/memory/memory.ts`: the raw log is append-only and nothing is deleted, forgetting is only by overwriting, facts carry no strength or use count (a search lists them newest first), every fact cites its raw log lines or an imported document (`import:<folder>/<path>`, no copy kept; what the user says outweighs it), facts are one of three kinds (semantic, episodic, procedural) and hold only what is particular to the user, and MEMORY.md holds at most 8,000 characters. Facts are written only by dreaming ([apps/server/memory/dreamer.ts](apps/server/memory/dreamer.ts)), never by a conversation tool.
- **Outside MCP servers are the owner's.** Meow adds, changes or removes one only when the owner asks (in `apps/server/extensions.ts`, `mcp_server_set` adds or changes one after its card and `mcp_server_remove` removes one; or the settings window through `apps/server/settings.ts`), and an agent working here never adds one. Claude Code and Pi get Meow's own MCP servers, the owner's servers and those the owner's plugins bring, each under its own name (`mcp__<server>__<tool>`): Claude Code through its MCP config (`mcpConfig` in `apps/server/claude-code/harness.ts`, where plugins' own servers are in `deniedMcpServers` and written in as `plugin_<plugin>_<server>`), Pi through `apps/server/pi/tools.ts` and `apps/server/owner-servers.ts`. On the owner's subscription Claude Code also gets the claude.ai connectors. Every MCP tool call, whatever its server, passes the control in the adapter's hook, and a server the control does not know is refused. Meow never writes to the owner's other AI tools' settings.
- **Keep Meow's Claude Code apart from the owner's setup.** It shares only the owner's login (their own `CLAUDE_CONFIG_DIR`): `settingSources: ['project']` (Meow's work folder), `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`, `strictMcpConfig` and `ENABLE_CLAUDEAI_MCP_SERVERS=false` on an API key (on the subscription the claude.ai connectors are on, behind the control), `allowedMcpServers` naming exactly the servers Meow writes into its MCP config (and the connectors on the subscription) and no edits to the work folder's `.mcp.json` or `.claude/settings*.json`, so no other MCP config starts a server, skills in the work folder, plugins only those the owner picks or ticks in the first-run steps or the settings window, or allows on the card when Meow's `setting_set` asks (the owner's own installed ones are read, never written), and no API-key variables in its environment. It runs on the owner's subscription by default, for the owner only. When the owner picks an Anthropic API key (in the first-run steps or the settings window), the key is kept only in the macOS Keychain on their Mac, never in the repository, logs, the server's files or any settings JSON; Claude Code reads it itself through `apiKeyHelper` (a `security` command, no value) only while that choice holds. Agents never handle the key's value, and no test or fixture holds a real key.
- **Meow runs no commands.** Its Claude Code gets no tool that runs a command (`COMMAND_TOOLS` in `apps/server/claude-code/harness.ts` are always disallowed), and its file tools read and write only in the work folder (`apps/server/claude-code/file-tools.ts`); debug mode opens only the checkout and the app's logs to reading. When a task needs a command, Meow says so instead.
- **Meow reaches every setting.** Each value the owner changes in the settings window or the first-run steps is a key of the ledger in `apps/server/setting-ledger.ts`, which the window (`PUT /settings/:key`) and Meow's `setting_set` both write, and `settings_read` shows; a key that can open or widen what Meow may do asks on the card both ways. The values that live in the app (`packages/shared/src/app-settings.ts`: transcription model, opening at login) go through `APP_SETTINGS` in `apps/desktop/app/settings.ts`, which the window writes, and Meow reaches them by asking the panel (`apps/server/app-calls.ts`). Every other write route, every native command in `apps/desktop/src-tauri/src/main.rs` and every key the app keeps in its storage has a row in `apps/server/setting-reach.ts`: the tool that reaches it, the setting it is, or why it is not a setting. `apps/server/test/setting-reach.test.ts` fails when one has no row, a row is stale or a named tool is missing.
- **The app keeps what it stores in one place.** Only `apps/desktop/app/storage.ts` touches `localStorage`, under the keys of `packages/shared/src/storage-keys.ts`; `jarvish/local-storage` ([lint/local-storage.ts](lint/local-storage.ts)) fails anywhere else in `apps/desktop/app/`.
- **Every step on the Mac passes the policy.** Desktop and browser tools (Cua Driver's, offered under their own names on the mac MCP server) pass the control: every MCP tool call is decided in the adapter's hook (`Control.decide` in `apps/server/control/control.ts`, with the Mac's rules in `apps/server/control/tools.ts`: allow, ask on the card, or deny), and a tool runs only on the grant that decision left for those arguments (`passed`); a page's or tool's own hints never skip it, and none reads or operates Meow's own windows. `screen_look` hands over the window the owner pointed at in another app (`apps/server/control/snapshot.ts`): the panel sends where the pointer was as they finished speaking, only when it was on no window of Meow's own (`pointed` in `apps/desktop/src-tauri/src/pointing.rs`); Cua Driver reads that window as their words reach the server only while looking is allowed (under ask only which window it is, named on the card, and the window once the card is allowed; under deny nothing), it is held for that turn alone, given to the model only after the gate, and never takes a password field or Meow's own windows. Cua Driver cannot read the selection, so at the same moment the panel reads the selected text of that window's app through Accessibility, only when the focused element is in that window (`dictation_field_selected` in `apps/desktop/src-tauri/src/dictation.rs`: no key sent, the clipboard untouched). Cua Driver runs inside Meow's permissions (`--embedded`), attaches only to the owner's running Chrome (`--grant existing-profile`), and keeps no logs, telemetry, update check or computer history (`cuaEnv` in `apps/server/control/cua.ts`); its version stays pinned. Debug mode's tools (`apps/server/debug.ts`) exist only while the owner has switched it on in the settings window, or allowed it on the card when Meow's `setting_set` asks, and that switch is their permission to read Meow's logs, run the checkout's `bun run` checks and run `debug_restart` without a card, as the Debug section's Restart button does.
- **Keep the server's checks.** It listens on `127.0.0.1` only and checks the Host, the Origin and a token on every request. The one exception is the listener a sign-in to an MCP server opens for its browser (`apps/server/mcp-oauth.ts`): on `127.0.0.1` only, for one sign-in, it answers only `GET /callback` with its own Host and that sign-in's one-time `state`, and closes once answered or after 5 minutes. What a sign-in grants is kept only in the macOS Keychain (`jarvish.mcp-oauth`); the server's entry holds only `signedInAt`.
- **Keep frames isolated.** A frame Meow draws runs in the app's sandboxed `frame:` iframe with no network, connections, nested frames or forms, and never reaches the page, the token or the server. Its only line out is `postMessage` to the page, whose messages the page checks for shape and passes on as data (`meow.say`, and `fetch`, which the server sends only to the frame's declared hosts over https, after the card (a read the owner always allowed for that frame and host skips it), with `${NAME}` filled in and its value kept out of the answer).
- **Where what the model reads goes.** What code can check is checked by the tool (its schema, its error and result words), never asked in words. A tool's description says what it does in a phrase, and an argument's only what its name leaves out (`apps/server/test/mcp.test.ts` caps both). Each of Meow's own MCP servers has instructions (`apps/server/server-instructions.ts`) that say what the server is and the few rules that must fire without being looked up (when to show, react, read the screen, ask about a word). How to use a group of tools goes in a shipped skill (meow-screen, meow-mac, meow-memory, meow-settings), read only when needed. What holds whatever tools Meow has goes in `apps/server/instructions.ts`.
- Docs are in English, and so is everything the model reads: Meow's built-in instructions (`apps/server/instructions.ts`), the instructions of Meow's own MCP servers (`apps/server/server-instructions.ts`), tool descriptions and results, and the SOUL.md starter. They call the person "the user". What the owner reads follows the language picked in the settings window (English or Japanese; until the owner picks one, the Mac's language, English when it is neither): the app's words live in `apps/desktop/app/i18n/`, the words the server writes for the owner (cards, notices, step labels, settings answers) in `apps/server/words/`, and Meow replies in that language, never one guessed from what the owner says.

## Tech stack

- Server: Node 26 (`node:sqlite`, type stripping), in the app Bun's `--compile` (Bun's own terminal for signing Claude Code in), Hono with `@hono/node-server`, `@lydell/node-pty`, the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`, its own Claude Code program, hook callbacks, `canUseTool`), Pi (`@earendil-works/pi-agent-core`, `@earendil-works/pi-ai`), Cua Driver (`cua-driver mcp`, an MCP server over stdio, pinned in `apps/server/control/cua.ts`)
- Desktop app: Tauri 2 (Rust), React 19, [vercel-labs/ui](https://github.com/vercel-labs/ui) (`@ui-sdk/react`, `@ui-sdk/core`), Lucide icons (`lucide-react`), Vite 8
- MCP: `@modelcontextprotocol/sdk` (Streamable HTTP, stateless, JSON responses), input schemas and every other check in zod (the frames' shape too)
- Voice in Rust: ONNX Runtime through `ort` (loaded at run time), speech.cpp's `speech worker` as a separate process (Haas, Parakeet), FluidAudio in `fluid worker`, a Swift program of the same protocol (Cohere Transcribe 2.0, for comparing in the transcription test), realfft
- oxlint (lint), `bun fmt` (format), Vitest (unit)

## Skills

Skills live in `.agents/skills/<name>/SKILL.md` (`.claude/skills/<name>` links to each). Those named in `SHIPPED_SKILL_NAMES` (`apps/server/shipped-skills.ts`) also ship with Meow: the server puts them with the owner's skills (listed in the settings window, theirs to remove or rewrite) and brings a new copy at start while the owner has not rewritten it.

- meow-screen, meow-mac, meow-memory, meow-settings: how Meow uses its own tools (the screen and the frames under a reply; the Mac and web pages; the long-term memory; MCP servers, plugins, skills, the speech vocabulary and Meow's settings). Shipped.
- ui-sdk: UI SDK (`@ui-sdk/react`, `@ui-sdk/core`) in apps/desktop/app/: where its reference lives and the rules it keeps. Written for the installed version (beta): when the version changes, update the skill from the installed docs and types. Frames use no UI SDK.
