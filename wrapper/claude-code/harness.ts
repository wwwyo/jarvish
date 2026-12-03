// Claude Code as a harness: the ordinary interactive `claude`, run on the owner's own subscription in a
// terminal nobody sees. The person's words are pasted in; what happens comes back through Claude Code's hooks
// (hook.mjs posts each one to the wrapper), not by reading the screen.
//
// Jarvis's Claude Code signs in as the owner's own Claude Code does (the same login, by default the same
// CLAUDE_CONFIG_DIR), but takes nothing else of the owner's setup: only the settings of Jarvis's work folder
// (--setting-sources project) and the wrapper's, no CLAUDE.md, only the wrapper's MCP servers, only the plugins
// named here, and skills from the work folder.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { PermissionMode } from '../../src/permission-mode.ts';
import { type AlwaysContext, type AlwaysLoaded, alwaysWarning } from '../always.ts';
import { ALLOW, ALWAYS, alwaysOptions } from '../answers.ts';
import { withBuiltInSkills } from '../built-in-skills.ts';
import { BUNDLED } from '../bundled.ts';
import type { ContextUse, ModelInfo, NoticeKind } from '../events.ts';
import {
  type Extensions,
  fingerprint,
  type McpServerEntry,
  passesToServer,
  type Skill,
  syncSkills,
  variablesOf,
} from '../extensions.ts';
import type { HarnessContext, HarnessEvent, HarnessSession, ModelChoice } from '../harness.ts';
import { languageInstruction } from '../instructions.ts';
import { API_KEY_HELPER } from '../keychain.ts';
import { pluginMcpServers } from '../plugins.ts';
import { drawsOnPanel, JARVIS_MCP, toolLabel } from '../tool-labels.ts';
import { ToolPermissions } from '../tool-permissions.ts';
import { type Words, wordsFor } from '../words/index.ts';
import { type Elicitation, elicitationOf, elicitationSteps, MAX_FIELDS } from './elicitation.ts';
import { type Pty, type SpawnPty, spawnPty } from './pty.ts';
import { blockedMessage, permissionRequest, toolQuestions } from './questions.ts';
import { Screen } from './screen.ts';

export const HOOK_SCRIPT = fileURLToPath(new URL('./hook.mjs', import.meta.url));

/** Where the skills the owner adds through Jarvis are written: the work folder's own, which only Jarvis reads. */
export function skillsFolder(workDir: string): string {
  return join(workDir, '.claude', 'skills');
}

// The same events Orca listens to for "working / waiting / done", less the ones a hidden, single-session
// Claude Code never needs (see README: what each hook is for).
const HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'PermissionDenied',
  'Notification',
  'Stop',
  'StopFailure',
  'Elicitation',
] as const;

/** AskUserQuestion holds one to four questions. */
const MAX_QUESTIONS = 4;
/** Hooks that take a tool matcher. */
const TOOL_HOOKS = new Set<string>([
  // Elicitation's matcher is the MCP server's name.
  'Elicitation',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'PermissionDenied',
]);

/** Claude Code's own multiple-choice question; its terminal dialog is answered here instead. */
const ASK_USER_QUESTION = 'AskUserQuestion';

export interface ClaudeCodeOptions {
  /** The `claude` command. */
  claudeBin: string;
  /** Where the per-conversation settings and MCP files are written. */
  dataDir: string;
  /** The folder Claude Code works in. */
  workDir: string;
  /** Where hook.mjs posts, for example http://127.0.0.1:8790/hooks. */
  hookUrl: string;
  instructions: string;
  /**
   * SOUL.md and what the owner always loads (always.ts). SOUL.md joins the system prompt; the list is read at
   * each SessionStart (start, resume, compaction) and given to Claude as that hook's context.
   */
  always?: AlwaysContext;
  /** The model when the owner picked none (JARVIS_CLAUDE_MODEL); unset leaves it to Claude Code. */
  model?: string;
  /** The models the owner can switch a conversation to on the panel (full names, so Code Mode stays on). */
  models?: readonly ModelChoice[];
  pluginDirs?: readonly string[];
  /**
   * The plugins picked in the setup (plugins.ts): those Jarvis offers that are on and fetched, and the owner's
   * own Claude Code's that they carry over, read at each start. A change restarts Claude Code at the next message.
   */
  plugins?: { dirs(): string[] };
  /**
   * The MCP servers, plugins and skills the owner added (extensions.ts), read at each start. When they change,
   * the next message restarts Claude Code and resumes the session.
   */
  extensions?: { extensions(): Extensions };
  /**
   * Which MCP tools run without a card (tool-permissions.ts), read at each tool call. Left out, it is made from
   * `extensions` and the plugins, with nothing kept for a plugin's servers.
   */
  permissions?: ToolPermissions;
  /** Opens a page an MCP server asks the owner to open (to sign in), once they said yes on the card. */
  openUrl?: (url: string) => Promise<boolean>;
  /** The skills that are part of Jarvis (built-in-skills.ts); read from their files at each start when left out. */
  builtInSkills?: readonly Skill[];
  /** How long a permission question waits; must match the wrapper's own limit. */
  askTimeoutMs: number;
  /**
   * Claude Code's permission mode when the owner has not picked one in the settings window: `auto` (the default)
   * lets its classifier run what it judges safe and block the rest, `default` asks before each step no rule
   * allows, `acceptEdits` asks for all but file edits.
   */
  permissionMode?: PermissionMode;
  /**
   * Claude Code's Code Mode (experimental): Claude writes JavaScript that calls its tools, run in the session's
   * REPL tool, instead of calling them one at a time. Each tool call inside still passes the same hooks and
   * permission questions. Its first session asks once whether to turn it on; the wrapper answers yes itself.
   */
  codeMode?: boolean;
  /**
   * What the owner set up (setup.ts), read at each start: the way Claude Code signs in, its permission mode and
   * Code Mode. A change restarts Claude Code at the next message.
   */
  setup?: ClaudeSetup;
  spawn?: SpawnPty;
  /** The Node that runs hook.mjs (in the app's executable, the executable itself runs it). */
  nodeBin?: string;
  readyTimeoutMs?: number;
  acceptTimeoutMs?: number;
  /**
   * How long a turn may go with Claude Code's screen standing still and no hook waiting on the owner before it
   * counts as stuck. While it works, its spinner and timer redraw several times a second; a still screen means it
   * waits on something drawn there (a dialog nobody sees) or stopped without its Stop hook.
   */
  stallTimeoutMs?: number;
  /**
   * How long the screen stays still before a question drawn on it (folder trust, Code Mode) is answered. Claude
   * Code ignores keys pressed the moment a question appears, and a cursor move it ignored would make Enter pick
   * the wrong option (for folder trust, "No, exit").
   */
  dialogSettleMs?: number;
}

/** The owner's setup choices the harness reads (setup.ts keeps them). */
export interface ClaudeSetup {
  /**
   * `subscription`: the owner's own Claude Code login. `api-key`: the Anthropic API key kept in the macOS
   * Keychain, which Claude Code reads itself through its `apiKeyHelper`; never put in its environment or files.
   */
  auth(): ClaudeAuth;
  /** `on`: Code Mode, its first-run question answered yes by the wrapper; `off`: Code Mode stays off. */
  codeMode(): CodeModeChoice;
  /** The permission mode the owner picked in the settings window, or the wrapper's default. */
  permissionMode?(): PermissionMode;
  /**
   * Which memory Jarvis keeps: `jarvis`, the memory plugin Jarvis offers (plugins.ts), with Claude Code's own auto
   * memory off; or `claude-code`, Claude Code's own auto memory, with Jarvis's plugin off. Jarvis's unless picked.
   */
  memory?(): MemoryChoice;
  /** Called before each message: lets the setup notice what changed outside it (a key removed from the Keychain). */
  check?(): Promise<void>;
}

export type ClaudeAuth = 'subscription' | 'api-key';
export type MemoryChoice = 'jarvis' | 'claude-code';
export type { PermissionMode };
export type CodeModeChoice = 'on' | 'off';

export class ClaudeCodeHarness {
  readonly name = 'claude-code';
  readonly models: readonly ModelChoice[];
  readonly #model: string | undefined;
  readonly #options: ClaudeCodeOptions;
  readonly #byHookToken = new Map<string, ClaudeCodeSession>();

  constructor(options: ClaudeCodeOptions) {
    this.#options = {
      ...options,
      permissions:
        options.permissions ??
        new ToolPermissions({
          extensions: options.extensions,
          pluginDirs: () => [
            ...(options.pluginDirs ?? []),
            ...(options.plugins?.dirs() ?? []),
            ...(options.extensions?.extensions().plugins ?? []),
          ],
        }),
    };
    this.models = options.models ?? [];
    this.#model = options.model;
  }

  defaultModelLabel(w: Words): string {
    return this.#model ? w.model.defaultOf(this.#model) : w.model.claudeCodeDefault;
  }

  async start(context: HarnessContext): Promise<HarnessSession> {
    const session = new ClaudeCodeSession(this.#options, context, {
      register: (token, it) => this.#byHookToken.set(token, it),
      unregister: (token) => this.#byHookToken.delete(token),
    });
    session.spawn();
    return session;
  }

  /** Answers a hook posted by hook.mjs. Null for a token no running session owns. */
  handleHook = async (token: string, payload: unknown): Promise<{ output: unknown } | null> => {
    const session = this.#byHookToken.get(token);
    if (!session) return null;
    return { output: await session.onHook(payload) };
  };
}

interface Registry {
  register(token: string, session: ClaudeCodeSession): void;
  unregister(token: string): void;
}

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

class ClaudeCodeSession implements HarnessSession {
  readonly #options: ClaudeCodeOptions;
  readonly #context: HarnessContext;
  readonly #registry: Registry;
  readonly #dir: string;
  #sessionId: string;
  #resuming: boolean;
  #pty: Pty | null = null;
  #hookToken = '';
  #screen = new Screen();
  #ready = deferred();
  #started = false;
  #accepted: Deferred | null = null;
  /**
   * The words being handed over: from the message until Claude Code takes them (UserPromptSubmit). A stop in this
   * time resolves `stopped`, so the message stops waiting on a start or a screen that may never move.
   */
  #handing: { turnId: string; stopped: Deferred } | null = null;
  #turnId: string | null = null;
  /** Hooks being answered now (some wait on the owner): while one is open, a still screen is no stall. */
  #hooksOpen = 0;
  /** When Claude Code last drew anything. */
  #drawnAt = Date.now();
  #stallWatch: ReturnType<typeof setInterval> | null = null;
  #signInShown: string | null = null;
  /** Code Mode's one-time question is answered at most once for each start of Claude Code. */
  #codeModeAnswered = false;
  /** The look at the screen for a question to answer, once its drawing has settled. */
  #dialogLook: ReturnType<typeof setTimeout> | null = null;
  /** The folder-trust question is answered at most once for each start of Claude Code. */
  #trustAnswered = false;
  /** What the owner had added when Claude Code last started. */
  #extensionsSeen = '';
  /** The model the owner picked (null: the default), and the one Claude Code last started with. */
  #model: string | null;
  #modelStarted: string | null = null;
  /** The setup Claude Code last started with (setup.ts), so a change restarts it. */
  #setupStarted = '';
  #codeModeChoice: CodeModeChoice = 'off';
  #closed = false;

  constructor(options: ClaudeCodeOptions, context: HarnessContext, registry: Registry) {
    this.#options = options;
    this.#context = context;
    this.#registry = registry;
    this.#dir = join(options.dataDir, 'claude-code', context.conversationId);
    this.#sessionId = context.resumeId ?? randomUUID();
    this.#resuming = context.resumeId !== null;
    this.#model = context.model;
  }

  get resumeId(): string {
    return this.#sessionId;
  }

  spawn(): void {
    const options = this.#options;
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    mkdirSync(options.workDir, { recursive: true });

    const extensions = options.extensions?.extensions() ?? NO_EXTENSIONS;
    this.#extensionsSeen = this.#fingerprint(extensions);
    // Skills live in the work folder's .claude/skills, which only this Claude Code reads (project settings): the
    // built-in ones, written afresh at every start, and those the owner added.
    syncSkills(skillsFolder(options.workDir), withBuiltInSkills(extensions.skills, options.builtInSkills));

    this.#hookToken = randomBytes(32).toString('base64url');
    this.#registry.register(this.#hookToken, this);
    const auth = options.setup?.auth() ?? 'subscription';
    this.#codeModeChoice = this.#codeModeNow();
    const permissionMode = this.#permissionModeNow();
    this.#setupStarted = this.#setupNow();
    const settingsPath = join(this.#dir, 'settings.json');
    const mcpPath = join(this.#dir, 'mcp.json');
    writeFileSync(settingsPath, JSON.stringify(claudeSettings(options, auth, permissionMode), null, 2), {
      mode: 0o600,
    });
    const pluginDirs = [
      ...new Set([...(options.pluginDirs ?? []), ...(options.plugins?.dirs() ?? []), ...extensions.plugins]),
    ];
    // --strict-mcp-config leaves out the MCP servers plugins bring too, so they are written in here.
    const pluginServers = Object.assign(
      {},
      ...pluginDirs.map((dir) => pluginMcpServers(dir, join(options.dataDir, 'plugin-data'))),
    ) as Record<string, unknown>;
    writeFileSync(
      mcpPath,
      JSON.stringify(mcpConfig(this.#context.mcp, extensions.mcpServers, pluginServers), null, 2),
      { mode: 0o600 },
    );
    // Only a server the owner added lets a key through (its *_API_KEY); a plugin's own servers never do.
    const variables = new Set(extensions.mcpServers.flatMap(variablesOf));
    this.#modelStarted = this.#model;
    const model = this.#model ?? options.model;

    const args = [
      // The work folder's settings and skills only: never the owner's own (user) settings, skills, agents,
      // commands, hooks or plugins.
      '--setting-sources',
      'project',
      '--settings',
      settingsPath,
      '--strict-mcp-config',
      '--mcp-config',
      mcpPath,
      '--permission-mode',
      permissionMode,
      '--append-system-prompt',
      [options.instructions, options.always?.soul() ?? ''].filter(Boolean).join('\n\n'),
      ...(this.#resuming ? ['--resume', this.#sessionId] : ['--session-id', this.#sessionId]),
      ...(model ? ['--model', model] : []),
      ...pluginDirs.flatMap((dir) => ['--plugin-dir', dir]),
    ];

    this.#screen = new Screen();
    this.#codeModeAnswered = false;
    this.#trustAnswered = false;
    this.#answers = 0;
    // A message may already be waiting for the start (a resume that failed and is tried again fresh);
    // keep its promise and only make a new one once the last start has happened.
    if (this.#started) this.#ready = deferred();
    this.#started = false;
    const pty = (options.spawn ?? spawnPty)(options.claudeBin, args, {
      cwd: options.workDir,
      env: claudeEnv(options, this.#hookToken, variables, this.#codeModeChoice !== 'off', this.#memoryNow()),
      // Wide, so a sign-in link is printed on one line.
      cols: 400,
      rows: 50,
    });
    this.#pty = pty;
    pty.onData((data) => this.#onScreen(data));
    pty.onExit(({ exitCode }) => this.#onExit(pty, exitCode));
  }

  async send(turnId: string, text: string): Promise<void> {
    const handing = { turnId, stopped: deferred() };
    this.#handing = handing;
    try {
      await this.#hand(turnId, text, handing.stopped.promise);
    } finally {
      if (this.#handing === handing) this.#handing = null;
    }
  }

  async #hand(turnId: string, text: string, stopped: Promise<void>): Promise<void> {
    await this.#options.setup?.check?.();
    // Stopped while the setup was read: start nothing.
    if (this.#handing?.turnId !== turnId) throw new Error(STOPPED);
    if (
      this.#pty &&
      this.#started &&
      (this.#extensionsChanged() || this.#model !== this.#modelStarted || this.#setupNow() !== this.#setupStarted)
    ) {
      this.#restart();
    }
    if (!this.#pty) this.spawn();
    await this.#waitReady(stopped);
    // The owner changed how Claude Code starts while it was still starting: this message goes to the new choice.
    if (this.#setupNow() !== this.#setupStarted) {
      this.#restart();
      await this.#waitReady(stopped);
    }
    this.#turnId = turnId;
    const accepted = deferred();
    this.#accepted = accepted;
    // Bracketed paste, so line breaks in the words do not send early; escapes are removed so the words
    // cannot drive the terminal. Enter goes separately, after the paste has landed.
    // oxlint-disable-next-line no-control-regex -- Removing control characters on purpose.
    const words = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
    this.#pty?.write(`\u001b[200~${words}\u001b[201~`);
    await sleep(50);
    this.#pty?.write('\r');
    const took = await within(
      Promise.race([accepted.promise, stopped.then(() => Promise.reject(new Error(STOPPED)))]),
      this.#options.acceptTimeoutMs ?? 20_000,
    );
    this.#accepted = null;
    if (!took) {
      // Something on its screen holds the words (a dialog nobody sees): say what, and start it afresh next time.
      this.#notice('failed', this.#withScreen(this.#words().notice.notReceived));
      this.#turnId = null;
      this.#stopClaude();
      throw new Error('Claude Code did not take the message (no UserPromptSubmit)');
    }
    this.#watchForStall();
  }

  setModel(model: string | null): void {
    this.#model = model;
  }

  /** True until the next message starts Claude Code with the model picked since it was last started. */
  get modelPending(): boolean {
    return this.#model !== this.#modelStarted;
  }

  /** Code Mode for this start: the setup's, else on when the wrapper turns it on. */
  #codeModeNow(): CodeModeChoice {
    return this.#options.setup?.codeMode() ?? (this.#options.codeMode ? 'on' : 'off');
  }

  /** The setup that changes how Claude Code starts, as one string to compare. */
  #setupNow(): string {
    return `${this.#options.setup?.auth() ?? 'subscription'} ${this.#codeModeNow()} ${this.#permissionModeNow()} ${this.#memoryNow()}`;
  }

  /** The memory for this start: the owner's pick, else Jarvis's. */
  #memoryNow(): MemoryChoice {
    return this.#options.setup?.memory?.() ?? 'jarvis';
  }

  /** The permission mode for this start: the owner's pick, else the wrapper's default, else auto. */
  #permissionModeNow(): PermissionMode {
    return this.#options.setup?.permissionMode?.() ?? this.#options.permissionMode ?? 'auto';
  }

  /** What the owner added, and what Jarvis always loads, changed since Claude Code last started. */
  #extensionsChanged(): boolean {
    const extensions = this.#options.extensions?.extensions() ?? NO_EXTENSIONS;
    return this.#fingerprint(extensions) !== this.#extensionsSeen;
  }

  /**
   * Taken before SOUL.md and the list are read for the start, so a change made in between costs one more
   * restart at the next message, never a SOUL.md or a list left stale.
   */
  #fingerprint(extensions: Extensions): string {
    // Which tools run without a card is read at each call, so changing it never starts Claude Code again.
    const servers = extensions.mcpServers.map(({ allowed: _allowed, ...server }) => server);
    return (
      fingerprint({ ...extensions, mcpServers: servers }) +
      JSON.stringify(this.#options.plugins?.dirs() ?? []) +
      (this.#options.always?.fingerprint() ?? '')
    );
  }

  /** The entries last warned about, so the same warning is not shown again. */
  #unread = '';

  /** What the owner always loads, as SessionStart's context; a warning names whatever could not be read. */
  async #sessionStart(): Promise<unknown> {
    const always = this.#options.always;
    if (!always) return {};
    const loaded = await always.load().catch((error: unknown): AlwaysLoaded => ({
      text: '',
      failed: [{ why: { kind: 'error', message: String(error) } }],
    }));
    // Once per change: a resume or a compaction that finds the same entries unreadable says nothing new.
    const unread = loaded.failed.length > 0 ? JSON.stringify(loaded.failed) : '';
    if (unread && unread !== this.#unread) this.#notice('warning', alwaysWarning(loaded.failed, this.#words()));
    this.#unread = unread;
    if (!loaded.text) return {};
    return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: loaded.text } };
  }

  /** Starts Claude Code again on the same session, so what the owner added is picked up and the talk goes on. */
  #restart(): void {
    this.#resuming = true;
    this.#respawn();
  }

  #respawn(): void {
    const pty = this.#pty;
    this.#pty = null;
    this.#registry.unregister(this.#hookToken);
    pty?.kill();
    this.spawn();
  }

  async abort(): Promise<void> {
    const handing = this.#handing;
    if (handing) {
      // Claude Code has not taken the words yet: it is still starting, or something on its screen holds them.
      // Either way it may never move, so it is stopped and the next message starts it afresh on the same session.
      this.#handing = null;
      this.#turnId = null;
      this.#accepted = null;
      this.#stopClaude();
      handing.stopped.resolve();
      this.#context.emit({ type: 'turn-end', turnId: handing.turnId, reason: 'aborted' });
      return;
    }
    const turnId = this.#turnId;
    if (!turnId) return;
    this.#turnId = null;
    this.#pty?.write('\u001b');
    this.#context.emit({ type: 'turn-end', turnId, reason: 'aborted' });
  }

  /**
   * Stops the Claude Code process without ending the conversation: the next message starts it again, resuming the
   * session once it has started.
   */
  #stopClaude(): void {
    const pty = this.#pty;
    this.#pty = null;
    this.#registry.unregister(this.#hookToken);
    if (this.#started) this.#resuming = true;
    pty?.kill();
  }

  /** Checks while a turn runs that Claude Code still moves; see `stallTimeoutMs`. */
  #watchForStall(): void {
    if (this.#stallWatch) return;
    const limit = this.#options.stallTimeoutMs ?? 60_000;
    this.#drawnAt = Date.now();
    this.#stallWatch = setInterval(
      () => {
        const turnId = this.#turnId;
        if (!turnId) {
          this.#stopWatching();
          return;
        }
        if (this.#hooksOpen > 0 || Date.now() - this.#drawnAt < limit) return;
        this.#stopWatching();
        this.#turnId = null;
        this.#notice('stopped', this.#withScreen(this.#words().notice.stalled));
        this.#emit({ type: 'turn-end', turnId, reason: 'failed' });
        this.#stopClaude();
      },
      Math.min(5_000, Math.max(10, Math.floor(limit / 4))),
    );
    this.#stallWatch.unref?.();
  }

  #stopWatching(): void {
    if (this.#stallWatch) clearInterval(this.#stallWatch);
    this.#stallWatch = null;
  }

  /** A notice with what Claude Code's screen last showed, when it shows any words. */
  #withScreen(message: string): string {
    const shown = this.#screen.lastWords();
    return shown ? `${message} ${this.#words().notice.screenShows(shown)}` : message;
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#stopWatching();
    if (this.#dialogLook) clearTimeout(this.#dialogLook);
    this.#registry.unregister(this.#hookToken);
    this.#pty?.kill();
    this.#pty = null;
  }

  /** One hook from hook.mjs. The return value is printed as the hook's output. */
  async onHook(payload: unknown): Promise<unknown> {
    this.#hooksOpen += 1;
    try {
      return await this.#answerHook(payload);
    } finally {
      this.#hooksOpen -= 1;
      // Answering a hook may take long (a question to the owner); the still time counts from its answer.
      this.#drawnAt = Date.now();
    }
  }

  async #answerHook(payload: unknown): Promise<unknown> {
    const hook = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    const event = hook.hook_event_name;
    const toolName = typeof hook.tool_name === 'string' ? hook.tool_name : '';

    switch (event) {
      case 'SessionStart': {
        const output = await this.#sessionStart();
        this.#started = true;
        this.#ready.resolve();
        return output;
      }
      case 'UserPromptSubmit':
        this.#accepted?.resolve();
        // The language is told with each message, so a new pick in the settings window holds from the next one.
        return {
          hookSpecificOutput: {
            hookEventName: 'UserPromptSubmit',
            additionalContext: languageInstruction(this.#context.language(), this.#context.assistant?.()),
          },
        };
      case 'PreToolUse':
        if (toolName === ASK_USER_QUESTION) return this.#answerQuestions(hook.tool_input);
        this.#toolPhase('start', toolName, hook.tool_input);
        // A tool of an added server (or a plugin's) asks before each call unless the owner let it run without
        // asking, whatever the mode: auto mode's classifier would otherwise decide for it. Read now, so a change
        // in the settings window or a 「常に許可」 holds from the next call.
        if (!isMcpTool(toolName) || isJarvisTool(toolName)) return {};
        return this.#permissions().allows(toolName) ? allowNow() : askFirst();
      case 'PostToolUse':
      case 'PostToolUseFailure':
        if (toolName !== ASK_USER_QUESTION) this.#toolPhase('end', toolName, hook.tool_input);
        return {};
      case 'PermissionRequest': {
        const request = permissionRequest(toolName, hook.tool_input, this.#words());
        // A tool the owner can set in the settings window can also be let run from now on, from the card.
        const settable = this.#permissions().find(toolName) !== null;
        if (settable) request.options = alwaysOptions(this.#words());
        const choice = await this.#context.ask(request);
        if (settable && choice === ALWAYS) this.#permissions().allowAlways(toolName);
        // Anything but a clear allow (no, no answer, a stopped turn) is a no.
        const allowed = choice === ALLOW || (settable && choice === ALWAYS);
        return {
          hookSpecificOutput: {
            hookEventName: 'PermissionRequest',
            decision: allowed ? { behavior: 'allow' } : { behavior: 'deny', message: 'The owner did not allow this.' },
          },
        };
      }
      case 'Elicitation':
        return this.#answerElicitation(elicitationOf(hook));
      case 'PermissionDenied':
        // Auto mode's classifier stopped a step. It cannot be undone from here, so the person is only told.
        this.#notice('blocked', blockedMessage(toolName, hook.tool_input, this.#words()));
        return {};
      case STATUS_EVENT:
        // Claude Code's status line: the model and how full the context is, after each change.
        this.#emit({ type: 'status', model: modelOf(hook.model), context: contextOf(hook.context_window) });
        return {};
      case 'Notification':
        if (hook.notification_type === 'auth_success') {
          this.#signInShown = null;
          this.#notice('signed-in', this.#words().notice.signedIn);
        }
        return {};
      case 'Stop': {
        const turnId = this.#turnId;
        if (!turnId) return {};
        this.#turnId = null;
        const answer = typeof hook.last_assistant_message === 'string' ? hook.last_assistant_message.trim() : '';
        if (answer) this.#emit({ type: 'text-delta', turnId, text: answer });
        this.#emit({ type: 'turn-end', turnId, reason: 'completed' });
        return {};
      }
      case 'StopFailure': {
        // The turn ended on an API error instead of an answer; without this it would look like it never ends.
        const [kind, message] = stopFailureNotice(hook.error, this.#words());
        this.#notice(kind, message);
        const turnId = this.#turnId;
        if (turnId) {
          this.#turnId = null;
          this.#emit({ type: 'turn-end', turnId, reason: 'failed' });
        }
        return {};
      }
      default:
        return {};
    }
  }

  #permissions(): ToolPermissions {
    return this.#options.permissions ?? new ToolPermissions({ extensions: this.#options.extensions });
  }

  /**
   * An MCP server's request for input, asked on the card and by voice instead of Claude Code's own dialog, which
   * nobody sees. A page to open (a sign-in) is opened only on the owner's yes; a form is asked field by field,
   * and one that wants something typed is turned down. No answer in time cancels it.
   */
  async #answerElicitation(elicitation: Elicitation | null): Promise<unknown> {
    const answer = (action: 'accept' | 'decline' | 'cancel', content?: Record<string, unknown>) => ({
      hookSpecificOutput: { hookEventName: 'Elicitation', action, ...(content ? { content } : {}) },
    });
    if (!elicitation) return answer('decline');
    const w = this.#words();
    const server = this.#permissions()
      .servers()
      .find((each) => each.name === elicitation.server);
    const steps = elicitationSteps(elicitation, server?.label ?? elicitation.server, w);
    if (steps.kind === 'refuse') {
      this.#notice('blocked', steps.message);
      return answer('decline');
    }
    if (steps.kind === 'page') {
      const choice = await this.#context.ask(steps.request);
      if (choice === null) return answer('cancel');
      if (choice !== ALLOW) return answer('decline');
      const opened = (await this.#options.openUrl?.(steps.url).catch(() => false)) ?? false;
      if (!opened) {
        this.#notice('failed', w.elicit.notOpened(server?.label ?? elicitation.server));
        return answer('cancel');
      }
      return answer('accept');
    }
    const content: Record<string, unknown> = {};
    for (const field of steps.fields) {
      const choice = await this.#context.ask(field.request);
      if (choice === null) return answer('cancel');
      const picked = field.values.get(choice);
      if (picked === undefined) return answer('decline');
      if (field.key !== null) content[field.key] = picked;
    }
    return answer('accept', content);
  }

  /** A step the panel shows as "working…", with what it does in a few words. Drawing on the panel is no step. */
  #toolPhase(phase: 'start' | 'end', toolName: string, input: unknown): void {
    if (!this.#turnId || !toolName || drawsOnPanel(toolName)) return;
    this.#emit({
      type: 'tool',
      turnId: this.#turnId,
      phase,
      name: toolName,
      label: toolLabel(toolName, input, this.#words()),
    });
  }

  /**
   * Claude Code's AskUserQuestion, asked one question at a time on screen and by voice. The answers go back
   * as the tool's input, which skips its terminal dialog. A question nobody answered stops the tool.
   */
  async #answerQuestions(toolInput: unknown): Promise<unknown> {
    const questions = toolQuestions(toolInput);
    if (!questions) return deny('Jarvis could not read the question.');
    const answers: Record<string, string> = {};
    for (const question of questions) {
      const choice = await this.#context.ask(question.request);
      const picked = question.request.options.find((option) => option.id === choice);
      if (!picked) return deny('The owner did not answer.');
      answers[question.text] = picked.label;
    }
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput: { ...(toolInput as Record<string, unknown>), answers },
      },
    };
  }

  async #waitReady(stopped: Promise<void>): Promise<void> {
    const readyMs = this.#options.readyTimeoutMs ?? 60_000;
    let wasStopped = false;
    const ready = await within(
      Promise.race([
        this.#ready.promise,
        stopped.then(() => {
          wasStopped = true;
        }),
      ]),
      readyMs,
    );
    if (wasStopped) throw new Error(STOPPED);
    if (ready) return;
    if (this.#signInShown) {
      // The sign-in link is already on the card, and Claude Code waits for it.
      throw new Error('Claude Code did not start (no SessionStart)');
    }
    if (this.#codeModeChoice !== 'off' && this.#screen.mentionsCodeMode()) {
      // Code Mode's question is up, but in words the harness does not know.
      this.#notice('stopped', this.#words().notice.codeModeUnreadable);
    } else {
      this.#notice('stopped', this.#withScreen(this.#words().notice.wontStart));
    }
    // Whatever holds it may never move: the next message starts it afresh instead of waiting on the same screen.
    this.#stopClaude();
    throw new Error('Claude Code did not start (no SessionStart)');
  }

  #onScreen(data: string): void {
    this.#drawnAt = Date.now();
    this.#screen.append(data);
    // Before the session starts, a question may be on screen: it is answered once the drawing has settled.
    if (!this.#started) {
      if (this.#dialogLook) clearTimeout(this.#dialogLook);
      const pty = this.#pty;
      this.#dialogLook = setTimeout(() => {
        this.#dialogLook = null;
        if (this.#pty === pty) this.#answerDialogs();
      }, this.#options.dialogSettleMs ?? 500);
    }
    const url = this.#screen.signInUrl();
    if (url && url !== this.#signInShown) {
      this.#signInShown = url;
      this.#notice('sign-in', this.#words().notice.signIn, url);
    }
  }

  /**
   * Questions Claude Code asks before its session starts, answered without asking the owner. What is on screen is
   * forgotten once a question is answered, so the same drawing is never answered twice; a question drawn again
   * (its keys came too early after all) is answered again.
   */
  #answerDialogs(): void {
    if (this.#started) return;
    // Asked the first time Claude Code starts in the work folder, before anything else. The work folder is
    // Jarvis's own, so the wrapper picks "Yes, I trust this folder" without asking the owner.
    if (!this.#trustAnswered) {
      const trust = this.#screen.trustPrompt();
      if (trust) {
        this.#answer(trust.yes);
        return;
      }
    }
    // Code Mode's one-time question comes before the session starts; anything drawn later is the session's own
    // output. Code Mode is always on, so the wrapper picks yes without asking the owner.
    if (this.#codeModeChoice !== 'off' && !this.#codeModeAnswered) {
      const optIn = this.#screen.codeModeOptIn();
      if (optIn) {
        this.#answer(optIn.yes);
      }
    }
  }

  #answers = 0;

  #answer(keys: string): void {
    // A few tries at most for each start: a question that comes back every time is not being answered.
    this.#answers += 1;
    if (this.#answers > 3) {
      this.#trustAnswered = true;
      this.#codeModeAnswered = true;
      return;
    }
    this.#screen.clear();
    this.#pty?.write(keys);
  }

  #onExit(pty: Pty, exitCode: number): void {
    if (this.#pty !== pty) return;
    this.#pty = null;
    this.#registry.unregister(this.#hookToken);
    if (this.#closed) return;
    console.error(`[jarvis] claude exited with ${exitCode} in ${this.#context.conversationId}`);
    // A resume that fails before the session starts (the history is gone) starts a fresh session instead.
    if (!this.#started && this.#resuming) {
      this.#resuming = false;
      this.#sessionId = randomUUID();
      this.spawn();
      return;
    }
    const turnId = this.#turnId;
    if (turnId) {
      this.#turnId = null;
      this.#notice('stopped', this.#words().notice.stopped);
      this.#emit({ type: 'turn-end', turnId, reason: 'failed' });
    }
    // The next message starts it again, resuming the same session.
    this.#resuming = true;
  }

  #emit(event: HarnessEvent): void {
    this.#context.emit(event);
  }

  /** The owner's words in the language they picked, read afresh each time it changes. */
  #words(): Words {
    return wordsFor(this.#context.language());
  }

  #notice(kind: NoticeKind, message: string, url?: string): void {
    this.#emit(url ? { type: 'notice', kind, message, url } : { type: 'notice', kind, message });
  }
}

function claudeSettings(
  options: ClaudeCodeOptions,
  auth: ClaudeAuth = 'subscription',
  permissionMode: PermissionMode = 'auto',
): unknown {
  const command = hookCommand(options.nodeBin);
  const askSeconds = Math.ceil(options.askTimeoutMs / 1000);
  const hooks: Record<string, unknown> = {};
  for (const event of HOOK_EVENTS) {
    // AskUserQuestion holds up to four questions, asked one after another.
    // An MCP server's form is asked field by field, after its first card.
    const timeout =
      event === 'PermissionRequest'
        ? askSeconds + 30
        : event === 'PreToolUse'
          ? askSeconds * MAX_QUESTIONS + 30
          : event === 'Elicitation'
            ? askSeconds * (MAX_FIELDS + 1) + 30
            : 15;
    const entry: Record<string, unknown> = { hooks: [{ type: 'command', command, timeout }] };
    if (TOOL_HOOKS.has(event)) entry.matcher = '*';
    hooks[event] = [entry];
  }
  return {
    hooks,
    // The status line is not drawn (nobody sees the terminal); it is how the model and the context reach the panel.
    statusLine: { type: 'command', command: `${command} status`, padding: 0 },
    // The wrapper's own tools only draw UI, so they never need a question. Which other MCP tools run without one
    // is decided at each call (PreToolUse, tool-permissions.ts), so a change holds without a restart.
    permissions: { allow: [`mcp__${JARVIS_MCP}`] },
    // A settings file's env wins over the process's, and the owner's own settings may turn Agent Teams on, which
    // Code Mode does not work with. Jarvis's Claude Code never uses it.
    env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '0' },
    // Only while the owner picked the API key: Claude Code reads it from the macOS Keychain itself. The file holds
    // the command, never the key, and without it Claude Code uses the owner's own login (the subscription).
    ...(auth === 'api-key' ? { apiKeyHelper: API_KEY_HELPER } : {}),
    // The owner picked auto mode in Jarvis, so Claude Code's own opt-in about it (a question or a notice on a
    // screen nobody sees) is answered here. Only this settings file (--settings) says so, not the owner's own.
    ...(permissionMode === 'auto' ? { skipAutoPermissionPrompt: true } : {}),
  };
}

function isMcpTool(toolName: string): boolean {
  return toolName.startsWith('mcp__');
}

function isJarvisTool(toolName: string): boolean {
  return toolName === `mcp__${JARVIS_MCP}` || toolName.startsWith(`mcp__${JARVIS_MCP}__`);
}

/** A tool the owner let run without a card: allowed here, so auto mode's classifier never decides for it. */
function allowNow(): unknown {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      permissionDecisionReason: 'The owner lets this tool run without asking.',
    },
  };
}

function askFirst(): unknown {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: 'The owner asked to be asked before each call of this tool.',
    },
  };
}

/** How Claude Code runs hook.mjs: with Node from the repository, or as the app's executable's `hook` command. */
export function hookCommand(nodeBin: string = process.execPath, bundled: boolean = BUNDLED): string {
  return bundled ? `${shellQuote(process.execPath)} hook` : `${shellQuote(nodeBin)} ${shellQuote(HOOK_SCRIPT)}`;
}

/** What hook.mjs names a status line run, which is no hook of Claude Code's own. */
export const STATUS_EVENT = 'StatusLine';

/** The status line's `model` ({ id, display_name }). */
export function modelOf(value: unknown): ModelInfo | null {
  if (!value || typeof value !== 'object') return null;
  const { id, display_name: name } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !id) return null;
  return { id, name: typeof name === 'string' && name ? name : id };
}

/** The status line's `context_window` (its size, the tokens taken now and their share). */
export function contextOf(value: unknown): ContextUse | null {
  if (!value || typeof value !== 'object') return null;
  const window = value as Record<string, unknown>;
  const size = window.context_window_size;
  if (typeof size !== 'number' || !(size > 0)) return null;
  const used =
    typeof window.total_input_tokens === 'number' && window.total_input_tokens > 0 ? window.total_input_tokens : 0;
  const percent = typeof window.used_percentage === 'number' ? window.used_percentage : Math.round((used / size) * 100);
  return { used, size, percent: Math.min(100, Math.max(0, percent)) };
}

function deny(reason: string): unknown {
  return {
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  };
}

/** What the person is told when a turn ends on an API error (StopFailure's `error`). */
export function stopFailureNotice(error: unknown, w: Words): [NoticeKind, string] {
  switch (error) {
    case 'rate_limit':
    case 'billing_error':
      return ['limit', w.notice.claudeLimit];
    case 'authentication_failed':
    case 'oauth_org_not_allowed':
    case 'account_on_hold':
      return ['sign-in', w.notice.claudeSignIn];
    default:
      return ['failed', w.notice.claudeError];
  }
}

const NO_EXTENSIONS: Extensions = { mcpServers: [], plugins: [], skills: [] };

function mcpConfig(
  mcp: { url: string; token: string },
  added: readonly McpServerEntry[],
  fromPlugins: Record<string, unknown> = {},
): unknown {
  // The plugins' first, so a server the owner added under the same name wins, and the jarvis server always does.
  const servers: Record<string, unknown> = { ...fromPlugins };
  // Claude Code fills each ${NAME} from its environment, so the keys never pass through the wrapper's files.
  for (const entry of added) {
    servers[entry.name] =
      entry.type === 'stdio'
        ? {
            type: 'stdio',
            command: entry.command,
            args: entry.args ?? [],
            env: Object.fromEntries((entry.env ?? []).map((name) => [name, `\${${name}}`])),
          }
        : { type: entry.type, url: entry.url, headers: entry.headers ?? {} };
  }
  servers[JARVIS_MCP] = { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } };
  return { mcpServers: servers };
}

/**
 * Variables Claude Code is not given: those that would make it use something other than the subscription signed
 * in here, the wrapper's own, and any other provider's key (`*_API_KEY`, set for Pi or Jev).
 */
function leftOut(key: string): boolean {
  return !passesToServer(key) || key.endsWith('_API_KEY');
}

/**
 * Claude Code's environment: the wrapper's own, less the variables above. A variable an added MCP server names
 * (its key, say NOTION_API_KEY) is let through for it, but never one that would change Claude Code's sign-in.
 */
function claudeEnv(
  options: ClaudeCodeOptions,
  hookToken: string,
  named: ReadonlySet<string>,
  codeMode: boolean,
  memory: MemoryChoice = 'jarvis',
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    const forAServer = named.has(key) && passesToServer(key);
    if (forAServer || !leftOut(key)) env[key] = value;
  }
  return {
    ...env,
    TERM: 'xterm-256color',
    // Claude Code's own memory only when the owner picked it over Jarvis's (setup.ts).
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: memory === 'claude-code' ? '0' : '1',
    // No CLAUDE.md, not even the owner's own ~/.claude/CLAUDE.md, which no setting source keeps out.
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    // Not the MCP servers of the owner's claude.ai account either.
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    // On or off here, whatever the owner's own shell says.
    CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: codeMode ? '1' : '0',
    JARVIS_HOOK_URL: options.hookUrl,
    JARVIS_HOOK_TOKEN: hookToken,
    JARVIS_ASK_WAIT_MS: String(options.askTimeoutMs * MAX_QUESTIONS + 20_000),
  };
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Why a message stopped waiting: the owner stopped the turn before Claude Code took the words. */
const STOPPED = 'Stopped before Claude Code took the message';

/** True when the promise settles within the time, false otherwise. */
async function within(promise: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([promise.then(() => true as const), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
