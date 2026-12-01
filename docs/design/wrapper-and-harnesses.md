# Design: Claude Code as a bot anyone can use, on the owner's Mac

Status: proposal. Nothing here is built yet. [日本語](wrapper-and-harnesses.ja.md)

## Goal

Claude Code is a strong agent, but it lives in a terminal: you sign in from a command line, answer permission prompts by pressing keys, and read errors meant for engineers. The main goal of this design is to **hide that terminal**, so that someone who is not an engineer can talk to Jarvis by chat or voice and get Claude Code's work done without ever seeing a terminal, a command or a stack trace.

Two more things follow from what the owner wants:

- **Jarvis works the owner's Mac**: files, apps, the browser. So Jarvis runs on that Mac, not in the cloud.
- **The agent underneath can be swapped**: Claude Code first, under the owner's own Claude subscription; [Pi](https://www.npmjs.com/package/@earendil-works/pi-agent-core) (which Flue already runs inside it); later others. The person talking to Jarvis sees the same thing whichever one answers.

So jarvish becomes a **wrapper** that runs on the Mac. Under it, a **harness** (Claude Code, Pi, …) does the thinking and the tool calls. The wrapper owns everything the person sees and everything Jarvis may touch: conversations, settings, the UI pieces, quiet mode, the Mac tools, memory, and every sign-in, question and error that reaches the person.

### What the person never sees

- A terminal, a command, a flag or a file path.
- A tool name, JSON, a permission rule or a stack trace.
- Anything that asks them to type into a terminal or edit a config file.

Everything that would show one of these is turned into a plain sentence, a button or a spoken question (see "Talking to someone who is not an engineer").

## Layers

```
 Clients     web chat UI (web/)     voice (voice/)     other MCP clients
                   │                     │                    │
                   └──── conversation API (HTTP + event stream, 127.0.0.1) ┘
                                         │
 Wrapper     conversations · settings · event stream · local storage
 (Node,      sign-in · questions · errors in plain words
  on the     MCP server "jarvis": show_ui, quiet, get/update_settings
  Mac)       Mac tools as MCP: files, apps, terminal, browser
             memory connection (recall + MCP)
                                         │
                              harness interface
                     ┌───────────────────┼───────────────────┐
 Harnesses     Claude Code               Pi              others later
              interactive CLI       pi-agent-core
              in a hidden PTY       in the wrapper
```

Rules that follow from this:

- Clients only talk to the wrapper. They never know which harness answered.
- Harnesses never draw anything and never touch the Mac on their own. They call the wrapper's MCP tools; the wrapper turns `show_ui` into UI events and runs the Mac tools under the owner's permission settings.
- Everything a harness may use comes from the wrapper as MCP servers: the wrapper's own tools, the Mac tools, memory, and later outside servers the owner adds.

## Conversation API (wrapper ↔ clients)

Served on `127.0.0.1` only. The web UI and the voice use the same API whichever harness answers.

| Call | What it does |
| --- | --- |
| `POST /conversations/:id/messages` | Sends what the person said or pressed. Takes an idempotency key, as today. |
| `GET /conversations/:id/events` | Server-sent events: `text-delta`, `ui` (blocks to draw), `quiet`, `tool` (a tool started or ended, for "working…" states), `ask` (a question waiting for the person's yes or no), `notice` (sign-in needed, a limit reached, something broke; always in plain words with one next step), `turn-end` (`completed`, `failed` or `aborted`). Resumable from an offset. |
| `POST /conversations/:id/answers/:askId` | The person's answer to an `ask`. |
| `POST /conversations/:id/abort` | Stops the answer in progress (barge-in). Must land before the next message is accepted. |
| `/mcp` | Settings, as today. |

Conversations, settings and stored events live in one SQLite file in the wrapper's data folder.

Binding to `127.0.0.1` is not enough on its own: any other program on the Mac, and any web page open in the browser (through DNS rebinding or a forged request), could reach this API and, through it, the files, the terminal and the browser. So every call carries a token that the wrapper makes at install and gives only to its own clients, and the wrapper rejects a request whose `Host` is not `127.0.0.1` or `localhost`, or whose `Origin` is not the wrapper's own web UI. This replaces the Cloudflare Access check that guards the Worker today.

## Harness interface (wrapper ↔ harness)

A harness is a small adapter in the wrapper's code. Its contract:

**Input**

- `start(session)`: the conversation id, the instructions (Jarvis's base instructions and the owner's own), the model when the harness lets the wrapper choose, the MCP servers to give it (URL and a per-session token), and the working folder. Returns a harness session id the wrapper stores, so the conversation can be resumed after a restart.
- `send(turn)`: one turn from the person (text, plus what the memory recalled for it).
- `abort()`: stop the turn in progress. Resolves when the harness confirms it stopped.
- `answer(askId, yes | no)`: the person's answer to a question the harness raised.

**Output**: one ordered stream of events per turn: `text-delta`, `tool-start` / `tool-end` (name and status only), `ask` (a permission question, in the harness's own terms; the wrapper rewrites it in plain words), `notice` (sign-in needed, limit reached, crashed; the wrapper rewrites it too), and exactly one `turn-end` with `completed`, `failed` (and why) or `aborted`.

What stays inside the harness: the agent loop, its history, its compaction and how it signs in to its model.

### Claude Code: the interactive CLI in a hidden terminal

The owner wants Claude Code to run under their own Claude subscription, the same way Orca runs it. So the harness does not use the Agent SDK or `claude -p`. It starts the ordinary interactive `claude` in a pseudo-terminal (PTY) that nobody sees, types the person's words into it, and learns what happens through Claude Code's hooks rather than by reading the screen.

One `claude` process per conversation, started like this (flags from the [CLI reference](https://code.claude.com/docs/en/cli-reference) and [settings](https://code.claude.com/docs/en/settings) docs, which say they work in interactive mode unless noted):

| Flag or variable | Why |
| --- | --- |
| `CLAUDE_CONFIG_DIR=<Jarvis's own folder>` | Jarvis has its own settings, session history and login, separate from the owner's own Claude Code. The owner signs in here once with their subscription (see "First sign-in"). |
| `--setting-sources user` | Reads only the user settings, which now come from Jarvis's own folder (written by jarvish). Settings and CLAUDE.md in the working folder are not read. |
| `--settings <file>` | Jarvis's hooks (below) and permission rules, written by jarvish for this session. |
| `--strict-mcp-config --mcp-config <file>` | Only the wrapper's MCP servers (`jarvis`, the Mac tools, memory), each an HTTP URL with a per-session token. Nothing from `.mcp.json`, `~/.claude.json` or plugins. |
| `--plugin-dir <dir>` | Only the plugins and skills Jarvis ships with. |
| `--append-system-prompt <text>` | Jarvis's base instructions and the owner's own. |
| `--session-id <uuid>` / `--resume <uuid>` | The wrapper picks the id, so it can resume the same conversation after a restart. |
| `--model <name>` | When the owner picks a model in the settings. |
| `--permission-mode default` | Claude Code asks before risky steps; those questions come to the wrapper through the `PermissionRequest` hook. |
| `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` | Claude Code's own memory stays off; Jarvis's memory comes from the wrapper. |

**Hooks instead of reading the screen.** The settings file registers [hooks](https://code.claude.com/docs/en/hooks) that run a tiny `jarvis-hook` command. It sends the hook's JSON to the wrapper (with the session token) and, where the hook can decide, waits for the wrapper's answer:

| Hook | Becomes |
| --- | --- |
| `SessionStart` | The session is ready (or resumed). |
| `UserPromptSubmit` | The turn started. |
| `PreToolUse` / `PostToolUse` | `tool-start` / `tool-end`, for "working…" states. |
| `PermissionRequest` | An `ask` event. The hook waits for the person's answer and returns `allow` or `deny`. No answer before a time limit means `deny`. |
| `Notification` (`permission_prompt`, `idle_prompt`, `auth_success`, `auth_storage_failure`, `elicitation_dialog`) | A safety net: if Claude Code is waiting on the screen for something no hook answered, the wrapper knows and raises a `notice` instead of hanging. |
| `Stop` | `turn-end`, with the answer from its `last_assistant_message`. |

**Typing in and stopping.** The person's turn is pasted into the PTY (bracketed paste, so line breaks don't send early) followed by Enter. `abort` sends Escape. The docs describe no other way to send input to a running interactive session, so the PTY is the only input path.

**The answer as it is written.** The interactive CLI has no documented stream of the text as it is written. `Stop` gives the whole answer at the end. The session transcript (a JSONL file under Jarvis's config folder) is written as the turn runs, but the docs call its format internal and say it can lag, so the harness only uses it, if at all, to show progress, never as the answer. For voice this means the answer is spoken when the turn ends; see open questions.

**The screen is kept, not shown.** The wrapper keeps the PTY's last screen in memory so it can tell what Claude Code is waiting on when no hook explains it, and so the owner can open it from an "advanced" view when something needs debugging. The person never needs it.

What cannot be switched off: managed policy settings an organisation put on the Mac still apply ([Claude Code features in the SDK](https://code.claude.com/docs/en/agent-sdk/claude-code-features), "What settingSources does not control").

Not confirmed from the docs: whether `--mcp-config` is limited in interactive mode (its row could not be read), the full stdin fields of `Stop` and `PermissionRequest` beyond those named above, whether hooks given through `--settings` always run (the docs only say they don't in `--bare` mode), and the exact transcript path under a custom `CLAUDE_CONFIG_DIR`.

### Pi

- Runs inside the wrapper process with `pi-agent-core`, one agent per conversation, its history stored in the wrapper's SQLite file.
- Uses the providers and catalogs in `src/settings/models.ts`, so the settings choose the model as now. The provider keys move from `wrangler secret` to a local env file the owner fills (names only in the repository).
- Gets its tools from the wrapper's MCP servers, called in process. Its permission questions come through the same `ask` event.

## Talking to someone who is not an engineer

Every place where Claude Code would show its terminal, the wrapper shows something else instead. These are the three that matter most.

### First sign-in

Jarvis's config folder starts with no login. The first time Claude Code needs one:

1. The wrapper notices (Claude Code asks for a login on its screen, or a turn fails with an auth error) and sends a `notice`: "Jarvis needs to sign in to your Claude account once." with a **Sign in** button.
2. Pressing it starts Claude Code's login in the hidden PTY, takes the sign-in link it prints, and opens it in the browser. The person signs in on claude.ai as usual.
3. When Claude Code reports success (`auth_success`), the wrapper says "Signed in." and sends the turn that was waiting.

The voice says the same thing and tells the person to look at the screen: signing in needs a browser.

### Questions before risky steps

When Claude Code (through `PermissionRequest`) or a Mac tool (through the wrapper's own check) wants a yes:

- The wrapper writes one sentence about what will happen, in the person's words: "Jarvis wants to delete 3 files in Downloads. OK?" Never the tool name or its input.
- The web UI shows it as a card with **Yes** and **No**. The voice reads the same sentence and takes "yes" or "no".
- No answer before the time limit, or barging in, means no. Jarvis then says it did not do it.
- Every question and answer is logged.

### When something goes wrong

Every error reaches the person as one plain sentence and one next step, never as output:

| What happened | What the person hears |
| --- | --- |
| Not signed in, or the login expired | "Jarvis needs to sign in again." + **Sign in** |
| The subscription's usage limit was reached | "Claude's limit for now is used up. It comes back at 15:00." (when the time can be read) |
| Claude Code is not installed or too old | "Jarvis needs an update to keep working." + **Fix it** |
| Claude Code crashed or stopped answering | The wrapper restarts it once and resumes the session. If that fails too: "Something went wrong and Jarvis stopped. Try again?" |
| A Mac tool was not allowed by macOS | "Jarvis isn't allowed to use Calendar yet." + **Open settings** (the right pane of System Settings) |

The details go to the wrapper's log for the owner.

## Tools as MCP

### `jarvis` (the wrapper's own)

| Tool | What the wrapper does with it |
| --- | --- |
| `show_ui` | Validates the blocks (the schema in `src/ui/blocks.ts`, unchanged) and sends a `ui` event. The web UI draws them; the voice ignores them. |
| `quiet` | Sends a `quiet` event: clients stop speaking and the wrapper holds back answers until the person calls Jarvis by name. |
| `get_settings`, `list_models`, `update_settings` | As today. |

The MCP URL carries the conversation (for example `/mcp/conversations/:id`), so a call lands in the right conversation without the harness passing ids around.

### Mac tools

What makes Jarvis useful on the Mac. Each group is its own MCP server the wrapper serves (or connects, see open questions) and passes to every harness:

- **Files**: read, search, write and move within folders the owner lists in the settings. Nothing outside them.
- **Apps**: open apps and run their actions through AppleScript / Shortcuts (calendar, reminders, music, …).
- **Terminal**: start a command, send it input, read its output, wait until it is idle. For Jarvis's own work; the person never sees it.
- **Browser**: open pages, read them and act on them in a browser profile set aside for Jarvis.

Every Mac tool call goes through one permission check in the wrapper:

- Each action has a level in the settings: `allow`, `ask` or `deny`. Reading is `allow` by default; writing, sending, deleting and buying are `ask`.
- `ask` becomes the question described above.
- Every call is logged with what was asked, what was allowed and the result.

macOS permissions (Accessibility, Automation, Screen Recording) are granted to the wrapper's process only, not to the harnesses.

### What we take from Orca

The owner already runs coding agents on this Mac with [Orca](https://github.com/stablyai/orca), a desktop app that runs agents such as Claude Code in their own terminals, with a git worktree and a built-in browser each, and lets agents drive all of it through one `orca` CLI. Its public docs ([CLI overview](https://orca.dev/docs/cli/overview), [settings](https://orca.dev/docs/settings), [bot security](https://orca.dev/docs/bots/security)) show ideas worth copying:

- **Run the agent's own CLI in a terminal and drive it from outside.** That is what the Claude Code harness above does, with the terminal hidden.
- **Status from the agent's hooks.** `orca agent hooks` lets agents report working / waiting / done. Our hooks do the same and become `tool`, `ask` and `turn-end` events.
- **One CLI any agent can use, plus a skill that teaches it.** Orca puts `orca` on each terminal's `PATH` and ships an `orca-cli` skill. The wrapper can offer a thin `jarvis` command with the same tools as its MCP servers, for harnesses that handle a CLI better than MCP.
- **Terminals as a tool group.** `orca terminal create`, `send`, `read` and `wait --for tui-idle`. The Mac tools get the same group.
- **The browser loop: snapshot, then act on element refs.** `orca snapshot`, then `orca click --element @e3` / `orca fill`; profiles (`orca tab profile list`) keep identities apart.
- **Permission presets on top of per-action levels.** Orca has Manual / Auto / Yolo and asks once before agents work in a repository. We add named presets over `allow` / `ask` / `deny` and ask once before Jarvis first works in a folder.
- **Rules live in the wrapper, not in the prompt.** Orca's bot security page says instructions given to a bot are not guarantees. Every limit here is checked by the wrapper when the tool runs.

Not confirmed from the public docs: how the `orca` CLI talks to the running app, and whether its browser is driven over CDP.

Adding a UI piece stays one change in `src/ui/blocks.ts` and one in `web/Blocks.tsx`, whatever the harness.

## Voice

The voice bot (`voice/`) runs on the same Mac and becomes just another client of the conversation API on `127.0.0.1`:

- What the person says goes to `POST …/messages`; text is read aloud; barge-in calls `abort`; `ask` and `notice` events are read out, and asks are answered by voice.
- The quick quiet gate stays in the voice bot, because it must act before any model hears the words. The `quiet` event lets the harness also ask for quiet.
- The voice bot does not pick a harness. That is the wrapper's job.

## Memory

Memory stays outside this repository, as now. The wrapper connects it once, through the existing port in `src/memory/port.ts`:

- `recall` runs in the wrapper before each turn, and its text goes to the harness with the turn.
- The memory's MCP server, if it has one, is passed to every harness like the wrapper's own.

## Migration from Flue on Cloudflare

Each step keeps something the owner can use.

1. Define the harness interface, the events and the conversation API in code that runs under Node and has no Cloudflare bindings (for example `src/core/`). Test it with a fake harness.
2. Add the Mac entry point: a Node process that serves the conversation API, the built `web/` and `/mcp` on `127.0.0.1`, and stores everything in SQLite. Move `show_ui` to the `jarvis` MCP server and add `quiet`. The web UI reads `ui` events instead of Flue's tool parts.
3. Write the Claude Code harness (hidden PTY, hooks, Jarvis's own config folder) with the first sign-in, questions and errors in plain words.
4. Point the voice at the Mac wrapper.
5. Add the Mac tools with the permission check: files, then the terminal, then apps, then the browser.
6. Write the Pi harness with `pi-agent-core` and the existing model catalog.
7. Remove Flue and the Worker entry once nothing uses them. The deployed Worker and its Durable Objects (`FlueJarvisAgent`, `JarvisSettings`) are not renamed, deleted or migrated by an agent; what happens to them is the owner's call.

## Open questions

1. **Speaking before the turn ends.** The interactive CLI only hands over the whole answer at `Stop`. For voice, is that wait acceptable, should Jarvis say a short "working on it" from the `tool` events, or is it worth reading the transcript as it grows despite its internal format?
2. **The first sign-in flow.** How Claude Code's login looks inside a PTY today (where the link appears, whether a code must be pasted back), and how the wrapper finds the link reliably. Needs a try on the Mac.
3. **Telling errors apart.** Which screen text or hook tells "usage limit reached" from "not signed in" from "network down", and whether the reset time can be read.
4. **What Jarvis may do without asking.** Default levels for each Mac action and Claude Code permission, the named presets, and whether some actions (paying, sending to other people, deleting) always ask whatever the settings.
5. **Questions nobody answers.** How long a question waits, and what Jarvis says when it gives up.
6. **Build or connect the Mac tools.** The wrapper's own files / apps / terminal / browser tools, or existing ones (MCP servers, or Orca's CLI). Connecting outside tools is the owner's decision (AGENTS.md).
7. **Running in the background.** Start at login (launchd), restart on crash, which process holds the macOS permissions, and how a non-engineer installs all of it (Claude Code included) without a terminal.
8. **Reaching Jarvis from outside the Mac.** Talking from a phone needs a way in to the Mac and an answer for when it is asleep. Left for later.
9. **One conversation, two harnesses?** Fixed per conversation, or switchable (histories are not portable)?
10. **The Cloudflare deployment.** Keep it as the remote way in, keep it read-only for old conversations, or retire it.
11. **Event storage.** How long stored events, questions and the Mac tool log are kept.
12. **Anthropic's terms for this use.** Whether running the owner's Claude Code subscription as an always-on bot, and letting other people talk to it, is within Anthropic's terms. The owner checks this before Jarvis runs unattended or for anyone else.
