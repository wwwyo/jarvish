# Navie's server

Commands and the rules of the whole repository: [AGENTS.md](../../AGENTS.md).

## Running

- The server runs on plain Node with type stripping, so its TypeScript is erasable only. The app ships it as one Bun executable. Anything Node-only, such as a native add-on, also gets a Bun path (`claude-code/pty.ts`).
- A file read from the repository goes through `ROOT` (`bundled.ts`) and into the build in `scripts/sidecars.ts`. A program the server runs ships as a sidecar. Check both with `bun run sidecars` and the executable in `apps/desktop/src-tauri/binaries/`, which also builds on Linux.
- Tests fake the Agent SDK's `query` and the terminal. They never start a real `claude`.
- The server listens on `127.0.0.1` only and checks the Host, the Origin and a token on every request. The one exception is the listener a sign-in to an MCP server opens (`mcp-oauth.ts`). It answers only that sign-in's `GET /callback` with its one-time `state`, and closes once answered or after 5 minutes.

## Memory

Keep these rules, which live in `memory/memory.ts`, intact.

- The raw log is append-only and nothing is deleted. Forgetting is only by overwriting.
- Every fact cites its raw log lines or an imported document (`import:<folder>/<path>`, no copy kept). What the user says outweighs a document.
- A fact is semantic, episodic or procedural, and holds only what is particular to the user. It carries no strength or use count. A search lists the newest first.
- Only dreaming (`memory/dreamer.ts`) writes facts, never a conversation tool.
- MEMORY.md holds at most 8,000 characters.

## Tools and permissions

- **Every MCP call passes the control.** `Control.decide` (`control/control.ts`) allows, asks on the card or denies, in the adapter's hook. A tool runs only on the grant left for those arguments. A server the control does not know is refused, and a page's or tool's own hints never skip it. Claude Code and Pi get the same servers, each under its own name. Only Claude Code also gets the claude.ai connectors.
- **Outside MCP servers are the owner's.** Navie adds, changes or removes one only when the owner asks, and an agent working here never adds one. Navie never writes to the owner's other AI tools' settings.
- **Claude Code shares only the owner's login** (`claude-code/harness.ts`). None of the owner's settings, CLAUDE.md files, MCP config, skills or API-key variables reach it, only what Navie gives it and the plugins the owner picks in Navie. It may not edit the work folder's `.mcp.json` or `.claude/settings*.json`. By default it runs on the owner's subscription, for the owner only, with the claude.ai connectors behind the control. `test/claude-code.test.ts` checks the flags.
- **The owner's Anthropic API key stays in the macOS Keychain**, as do MCP sign-ins. Claude Code reads the key itself through `apiKeyHelper`. No agent handles its value, and no test holds a real one.
- **Navie runs no commands** (`COMMAND_TOOLS`). Its file tools stay in the work folder. When a task needs a command, Navie says so.
- **Debug mode is the owner's switch**, in the settings window or on the card when `setting_set` asks. While it is on, Navie may read the checkout and its own logs, run the `bun run` checks and restart the app without a card (`debug.ts`).

## Looking at the Mac

- Navie reads the Mac and never acts in other apps. The one thing it opens is a page (`open_url`), on the card unless the page is on this Mac.
- `get_pointer` returns in one call the window under the pointer as the owner finished speaking, or the front one when the pointer is on none (`control/snapshot.ts`). The window is read only once looking is allowed and is held for that turn alone. It never takes a password field, and no tool reads Navie's own windows.
- Cua Driver (`control/cua.ts`) stays pinned, runs inside Navie's own macOS permissions, attaches only to the owner's running Chrome, and keeps no logs, telemetry or history.

## Settings

- Every setting the server keeps is a key of `setting-ledger.ts`, which the settings window and Navie's `setting_set` both write. A key that can widen what Navie may do asks on the card both ways. Navie reaches the settings the app keeps through `app-calls.ts`.
- Every other write route, native command and stored key has a row in `setting-reach.ts`, and its test fails without one.

## What the model reads

- Code checks what code can check (a tool's schema, its error and result words). Never ask for it in words.
- A tool's description is a phrase. An argument's says only what its name leaves out.
- `server-instructions.ts` holds, for each of Navie's own MCP servers, the few rules that must fire without being looked up. How to use a group of tools goes in a shipped skill. What holds whatever the tools goes in `instructions.ts`.
- Call the person "the user". Words the server writes for the owner live in `words/`.
