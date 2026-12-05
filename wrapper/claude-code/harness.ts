// Claude Code as a harness, run through the Claude Agent SDK: the Claude Code program the SDK ships (program.ts),
// on the owner's own subscription, driven over its SDK protocol. The person's words go in as SDK user messages;
// what happens comes back as SDK messages, hook callbacks, permission requests (`canUseTool`) and MCP servers'
// requests for input (`onElicitation`), never by reading a screen.
//
// Jarvis's Claude Code signs in as the owner's own Claude Code does (the same login, by default the same
// CLAUDE_CONFIG_DIR), but takes nothing else of the owner's setup: only the settings of Jarvis's work folder
// (`settingSources: ['project']`) and the wrapper's, no CLAUDE.md, only the wrapper's MCP servers, only the
// plugins named here, and skills from the work folder.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  type CanUseTool,
  type ElicitationResult,
  type HookCallbackMatcher,
  type HookEvent,
  type HookInput,
  type HookJSONOutput,
  type Options,
  type PermissionResult,
  type Query,
  query as sdkQuery,
  type SDKMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';

import { VARIABLE } from '../../src/header-value.ts';
import type { PermissionMode } from '../../src/permission-mode.ts';
import { type AlwaysContext, type AlwaysLoaded, alwaysWarning } from '../always.ts';
import { ALLOW, ALWAYS, alwaysOptions } from '../answers.ts';
import { scriptRuntime } from '../bundled.ts';
import { claudeModelLabel } from '../config.ts';
import type { ContextDetail, ContextUse, ModelInfo, NoticeKind } from '../events.ts';
import {
  type Extensions,
  fingerprint,
  type McpServerEntry,
  passesToServer,
  syncSkills,
  variablesOf,
} from '../extensions.ts';
import type { HarnessContext, HarnessEvent, HarnessSession, ModelChoice } from '../harness.ts';
import { languageInstruction } from '../instructions.ts';
import { API_KEY_HELPER } from '../keychain.ts';
import { headersHelper } from '../mcp-secrets.ts';
import { pluginMcpServers } from '../plugins.ts';
import { OTEL_RELAY_HEADER, OTEL_RELAY_PATH } from '../telemetry.ts';
import { drawsOnPanel, JARVIS_MCP, toolLabel } from '../tool-labels.ts';
import { ToolPermissions } from '../tool-permissions.ts';
import { launcherScripts, writeLaunchers } from '../variables.ts';
import { type Words, wordsFor } from '../words/index.ts';
import { type Elicitation, elicitationContent, elicitationOf, elicitationSteps } from './elicitation.ts';
import { blockedMessage, permissionRequest, toolQuestions } from './questions.ts';
import { type ResultTiming, TurnClock } from './turn-clock.ts';

/** Where the skills the owner adds through Jarvis are written: the work folder's own, which only Jarvis reads. */
export function skillsFolder(workDir: string): string {
  return join(workDir, '.claude', 'skills');
}

/** AskUserQuestion holds one to four questions. */
const MAX_QUESTIONS = 4;

/** Claude Code's own multiple-choice question, asked on the card and by voice instead. */
const ASK_USER_QUESTION = 'AskUserQuestion';

/** The SDK's `query`, or a stand-in in the tests. */
export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => Query;

export interface ClaudeCodeOptions {
  /** The Claude Code program (program.ts). */
  claudeBin: string;
  /** Where the per-conversation MCP file is written. */
  dataDir: string;
  /** The folder Claude Code works in. */
  workDir: string;
  instructions: string;
  /**
   * SOUL.md and what the owner always loads (always.ts). SOUL.md joins the system prompt, read when a session starts
   * and kept for it; the list is read at each SessionStart (start, resume, compaction) and given to Claude as that
   * hook's context.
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
  plugins?: {
    dirs(): string[];
    /** Those Jarvis offers: their servers' `node` runs on Jarvis's own runtime (bundled.ts). */
    ownDirs?(): string[];
    /** True while the wrapper keeps the talk in the memory's raw log itself (memory-log.ts), so the hooks do not. */
    keepsMemoryLog?(): boolean;
  };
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
  /** How long a permission question waits; must match the wrapper's own limit. */
  askTimeoutMs: number;
  /**
   * Claude Code's permission mode when the owner has not picked one in the settings window: `auto` (the default)
   * lets its classifier run what it judges safe and block the rest, `default` asks before each step no rule
   * allows, `acceptEdits` asks for all but file edits.
   */
  permissionMode?: PermissionMode;
  /**
   * What the owner set up (setup.ts), read at each start: the way Claude Code signs in and its permission mode. A
   * change restarts Claude Code at the next message.
   */
  setup?: ClaudeSetup;
  /** The SDK's `query`; the tests give their own. */
  query?: QueryFn;
  /** The clock a turn is timed by; the tests give their own. */
  now?: () => number;
}

/** The owner's setup choices the harness reads (setup.ts keeps them). */
export interface ClaudeSetup {
  /**
   * `subscription`: the owner's own Claude Code login. `api-key`: the Anthropic API key kept in the macOS
   * Keychain, which Claude Code reads itself through its `apiKeyHelper`; never put in its environment or files.
   */
  auth(): ClaudeAuth;
  /** The permission mode the owner picked in the settings window, or the wrapper's default. */
  permissionMode?(): PermissionMode;
  /** Called before each message: lets the setup notice what changed outside it (a key removed from the Keychain). */
  check?(): Promise<void>;
}

export type ClaudeAuth = 'subscription' | 'api-key';
export type { PermissionMode };

export class ClaudeCodeHarness {
  readonly name = 'claude-code';
  readonly models: readonly ModelChoice[];
  readonly #model: string | undefined;
  readonly #options: ClaudeCodeOptions;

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
    return new ClaudeCodeSession(this.#options, context);
  }
}

/** The person's words on their way to Claude Code: an async iterable the SDK reads, fed one message at a time. */
class Inbox implements AsyncIterable<SDKUserMessage> {
  #queue: SDKUserMessage[] = [];
  #waiting: ((result: IteratorResult<SDKUserMessage>) => void) | null = null;
  #closed = false;

  push(message: SDKUserMessage): void {
    if (this.#closed) return;
    const waiting = this.#waiting;
    if (waiting) {
      this.#waiting = null;
      waiting({ value: message, done: false });
    } else {
      this.#queue.push(message);
    }
  }

  close(): void {
    this.#closed = true;
    this.#waiting?.({ value: undefined, done: true });
    this.#waiting = null;
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const next = this.#queue.shift();
        if (next) return Promise.resolve({ value: next, done: false });
        if (this.#closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => {
          this.#waiting = resolve;
        });
      },
      return: () => {
        this.close();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}

/** One message of the person's on its way through Claude Code. */
interface Turn {
  id: string;
  /** The SDK message's uuid, which the turn's result names, so a stopped turn's late result ends nothing. */
  uuid: string;
  text: string;
  sent: boolean;
  /** Text has been shown for this turn: a later answer of the same turn starts on a new paragraph. */
  spoke: boolean;
  /** A new answer began since the last text: its first text starts on a new paragraph. */
  newAnswer: boolean;
  /** The content blocks of the answer under way that are text, by index, so their end is told (text-end). */
  textBlocks: Set<number>;
  /** A notice already says why the turn failed. */
  noticed: boolean;
  /** What the turn took inside Claude Code, while the turns are traced. */
  clock?: TurnClock;
  /**
   * Words the person said while the turn worked (add), which no result has named yet: Claude Code takes them in at
   * its next pause between steps, or, when the turn ended first, answers them next, still in this turn.
   */
  added: { uuid: string; text: string }[];
}

class ClaudeCodeSession implements HarnessSession {
  readonly #options: ClaudeCodeOptions;
  readonly #context: HarnessContext;
  readonly #dir: string;
  #sessionId: string;
  #resuming: boolean;
  #query: Query | null = null;
  #inbox: Inbox | null = null;
  /** Claude Code said it started (its init message): a resume that ends before this failed, not the talk. */
  #started = false;
  #turn: Turn | null = null;
  /** What the owner had added when Claude Code last started. */
  #extensionsSeen = '';
  /** The model the owner picked (null: the default), and the one Claude Code now thinks with. */
  #model: string | null;
  #modelStarted: string | null = null;
  /** The setup Claude Code last started with (setup.ts), so a change restarts it. */
  #setupStarted = '';
  /** The permission mode this Claude Code was started with. */
  #permissionModeStarted: PermissionMode = 'auto';
  #closed = false;

  constructor(options: ClaudeCodeOptions, context: HarnessContext) {
    this.#options = options;
    this.#context = context;
    this.#dir = join(options.dataDir, 'claude-code', context.conversationId);
    this.#sessionId = context.resumeId ?? randomUUID();
    this.#resuming = context.resumeId !== null;
    this.#model = context.model;
  }

  get resumeId(): string {
    return this.#sessionId;
  }

  #start(): void {
    const options = this.#options;
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    mkdirSync(options.workDir, { recursive: true });

    const extensions = options.extensions?.extensions() ?? NO_EXTENSIONS;
    this.#extensionsSeen = this.#fingerprint(extensions);
    // Skills live in the work folder's .claude/skills, which only this Claude Code reads (project settings): the
    // owner's, with those Jarvis ships among them (shipped-skills.ts).
    syncSkills(skillsFolder(options.workDir), extensions.skills);

    const auth = options.setup?.auth() ?? 'subscription';
    const permissionMode = this.#permissionModeNow();
    this.#permissionModeStarted = permissionMode;
    this.#setupStarted = this.#setupNow();
    const pluginDirs = [
      ...new Set([...(options.pluginDirs ?? []), ...(options.plugins?.dirs() ?? []), ...extensions.plugins]),
    ];
    // Strict MCP config leaves out the MCP servers plugins bring too, so they are written in here.
    const own = new Set(options.plugins?.ownDirs?.() ?? []);
    const runtime = scriptRuntime();
    const pluginServers = Object.assign(
      {},
      ...pluginDirs.map((dir) =>
        pluginMcpServers(dir, join(options.dataDir, 'plugin-data'), own.has(dir) ? runtime : undefined),
      ),
    ) as Record<string, unknown>;
    // A file only the owner can read, so the jarvis server's token is never on a command line, and Claude Code
    // fills each ${NAME} of an added server from its environment. A variable the owner keeps in Jarvis is read
    // from the Keychain by a script beside it that holds names only (variables.ts), so its value is never in a
    // file or in Claude Code's environment.
    const kept = new Set((extensions.variables ?? []).map((variable) => variable.name));
    const scripts = launcherScripts(extensions.mcpServers, kept);
    const paths = writeLaunchers(
      join(this.#dir, 'mcp-run'),
      Object.fromEntries(Object.entries(scripts).map(([file, { script }]) => [file, script])),
    );
    const launchers = Object.fromEntries(
      Object.entries(scripts).map(([file, { server }]) => [server, paths[file] ?? '']),
    );
    const mcpPath = join(this.#dir, 'mcp.json');
    writeFileSync(
      mcpPath,
      JSON.stringify(mcpConfig(this.#context.mcp, extensions.mcpServers, pluginServers, kept, launchers), null, 2),
      { mode: 0o600 },
    );
    // Only a server the owner added lets a key through (its *_API_KEY); a plugin's own servers never do. A variable
    // kept in Jarvis never goes through Claude Code's environment.
    const variables = new Set(extensions.mcpServers.flatMap(variablesOf).filter((name) => !kept.has(name)));
    this.#modelStarted = this.#model;
    const model = this.#model ?? options.model;
    const inbox = new Inbox();

    const sdkOptions: Options = {
      pathToClaudeCodeExecutable: options.claudeBin,
      cwd: options.workDir,
      env: {
        ...claudeEnv(variables),
        // The wrapper writes the talk to the memory's raw log (memory-log.ts), so the memory plugin's hooks do not.
        ...(options.plugins?.keepsMemoryLog?.() ? { MEMORY_LOG: 'off' } : {}),
        // While the turns are traced, Claude Code says where its time before the first request went and sends its
        // own traces through the wrapper to the same collector.
        ...(this.#context.measuring?.() ? tracingEnv(this.#context.conversationId, this.#context.mcp) : {}),
      },
      // The work folder's settings and skills only: never the owner's own (user) settings, skills, agents,
      // commands, hooks or plugins.
      settingSources: ['project'],
      settings: claudeSettings(auth, permissionMode) as Options['settings'],
      strictMcpConfig: true,
      extraArgs: { 'mcp-config': mcpPath },
      permissionMode,
      // The owner picked "never ask" (yolo) in the settings window, which the SDK takes only with this switch on.
      ...(permissionMode === 'bypassPermissions' ? { allowDangerouslySkipPermissions: true } : {}),
      systemPrompt: {
        type: 'preset',
        preset: 'claude_code',
        append: this.#append(),
        snapshot: true,
      },
      ...(this.#resuming ? { resume: this.#sessionId } : { sessionId: this.#sessionId }),
      ...(model ? { model } : {}),
      plugins: pluginDirs.map((path) => ({ type: 'local' as const, path })),
      includePartialMessages: true,
      hooks: this.#hooks(),
      // In bypassPermissions Claude Code would not call it (the hook asks there), so it is left out.
      ...(permissionMode === 'bypassPermissions' ? {} : { canUseTool: this.#canUseTool }),
      onElicitation: (request) => this.#answerElicitation(elicitationOf(request)),
      stderr: (data) => {
        // Claude Code's own warnings, for the wrapper's log; never shown to the owner.
        if (data.trim()) console.error(`[claude] ${data.trimEnd()}`);
      },
    };

    this.#started = false;
    const q = (options.query ?? (sdkQuery as QueryFn))({ prompt: inbox, options: sdkOptions });
    this.#query = q;
    this.#inbox = inbox;
    void this.#read(q);
  }

  #append(): string {
    const path = join(this.#dir, SYSTEM_PROMPT_FILE);
    if (this.#resuming) {
      const kept = readAppend(path);
      if (kept !== null) return kept;
    }
    const append = [this.#options.instructions, this.#options.always?.soul() ?? ''].filter(Boolean).join('\n\n');
    writeFileSync(path, JSON.stringify({ append }), { mode: 0o600 });
    return append;
  }

  async send(turnId: string, text: string): Promise<void> {
    const turn: Turn = {
      id: turnId,
      uuid: randomUUID(),
      text,
      sent: false,
      spoke: false,
      newAnswer: false,
      textBlocks: new Set(),
      noticed: false,
      added: [],
    };
    this.#turn = turn;
    await this.#options.setup?.check?.();
    // Stopped while the setup was read: start nothing.
    if (this.#turn !== turn) throw new Error(STOPPED);
    if (
      this.#query &&
      (this.#extensionsChanged() || this.#model !== this.#modelStarted || this.#setupNow() !== this.#setupStarted)
    ) {
      this.#restart();
    }
    if (!this.#query) this.#start();
    this.#hand(turn);
  }

  /**
   * Gives words said while the turn works to Claude Code at priority 'next': it takes them in at its next pause
   * between steps and goes on with them, and the turn's result names them too. False when no turn is running.
   */
  async add(turnId: string, text: string): Promise<boolean> {
    const turn = this.#turn;
    if (this.#closed || !turn || turn.id !== turnId) return false;
    // Still reading the setup: the words go with the turn's own.
    if (!turn.sent) {
      turn.text = `${turn.text}\n\n${text}`;
      return true;
    }
    if (!this.#inbox) return false;
    const added = { uuid: randomUUID(), text };
    turn.added.push(added);
    this.#handAdded(added);
    return true;
  }

  /**
   * Starts Claude Code before the message comes (the owner started talking, the panel connected), so its start,
   * its MCP servers and its plugins do not hold up the answer. What changed since it started restarts it now, as
   * the next message would.
   */
  warm(): void {
    if (this.#closed || this.#turn) return;
    if (
      this.#query &&
      (this.#extensionsChanged() || this.#model !== this.#modelStarted || this.#setupNow() !== this.#setupStarted)
    ) {
      this.#restart();
    }
    if (!this.#query) this.#start();
  }

  /** Claude Code is running and takes the next message at once. */
  get running(): boolean {
    return this.#query !== null;
  }

  /** Gives the turn's words to Claude Code. */
  #hand(turn: Turn): void {
    turn.sent = true;
    if (this.#context.timing) turn.clock = new TurnClock(this.#options.now ?? (() => performance.now()));
    this.#inbox?.push({
      type: 'user',
      message: { role: 'user', content: turn.text },
      parent_tool_use_id: null,
      uuid: turn.uuid as SDKUserMessage['uuid'],
    });
  }

  /** Gives words said during the turn to Claude Code, to be taken in at its next pause between steps. */
  #handAdded(added: { uuid: string; text: string }): void {
    this.#inbox?.push({
      type: 'user',
      message: { role: 'user', content: added.text },
      parent_tool_use_id: null,
      uuid: added.uuid as SDKUserMessage['uuid'],
      priority: 'next',
    });
  }

  setModel(model: string | null): void {
    this.#model = model;
    // Switched at once on the running Claude Code, keeping the talk; if that fails, the next message restarts it.
    const q = this.#query;
    if (!q || !this.#started) return;
    q.setModel(model ?? this.#options.model)
      .then(() => {
        if (this.#query === q && this.#model === model) this.#modelStarted = model;
      })
      .catch(() => {});
  }

  /** True until Claude Code thinks with the model picked since it last started. */
  get modelPending(): boolean {
    return this.#model !== this.#modelStarted;
  }

  /** The setup that changes how Claude Code starts, as one string to compare. */
  #setupNow(): string {
    return `${this.#options.setup?.auth() ?? 'subscription'} ${this.#permissionModeNow()}`;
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

  /** Starts Claude Code again on the same session, so what the owner added is picked up and the talk goes on. */
  #restart(): void {
    if (this.#started) this.#resuming = true;
    this.#stopClaude();
  }

  /** Ends the running Claude Code without ending the conversation: the next message starts it again. */
  #stopClaude(): void {
    const q = this.#query;
    const inbox = this.#inbox;
    this.#query = null;
    this.#inbox = null;
    inbox?.close();
    q?.close();
  }

  /** What fills the context, counted row by row (the context window opened from the panel). */
  async contextDetail(): Promise<ContextDetail | null> {
    const q = this.#query;
    if (!q) return null;
    const usage = await q.getContextUsage({ detail: 'full' }).catch(() => null);
    return usage ? contextDetailOf(usage) : null;
  }

  async abort(): Promise<void> {
    const turn = this.#turn;
    if (!turn) return;
    this.#turn = null;
    this.#context.emit({ type: 'turn-end', turnId: turn.id, reason: 'aborted' });
    if (!turn.sent) return;
    const q = this.#query;
    const added = new Set(turn.added.map(({ uuid }) => uuid));
    // Claude Code stops what it is doing and keeps the talk so far; its late result names this turn and ends nothing.
    const receipt = await q?.interrupt().catch(() => {
      // It did not stop: the next message starts it afresh on the same session.
      if (this.#query === q) this.#restart();
      return undefined;
    });
    // Words said during the turn that it had not taken in yet would still run after the stop, answering nobody:
    // starting Claude Code again on the same session drops them.
    if (receipt?.still_queued?.some((uuid) => added.has(uuid)) && this.#query === q) this.#restart();
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#stopClaude();
  }

  /** Everything Claude Code sends, until it ends. */
  async #read(q: Query): Promise<void> {
    let failure: unknown = null;
    try {
      for await (const message of q) {
        if (this.#query !== q) break;
        this.#onMessage(q, message);
      }
    } catch (error) {
      failure = error;
    }
    this.#onEnd(q, failure);
  }

  #onMessage(q: Query, message: SDKMessage): void {
    switch (message.type) {
      case 'system':
        if (message.subtype === 'init') {
          this.#started = true;
          this.#sessionId = message.session_id || this.#sessionId;
          this.#emit({ type: 'status', model: modelOf(message.model), context: null });
        }
        return;
      case 'stream_event': {
        // Only the answer itself: a subagent's words are its own work, not the reply.
        const turn = this.#turn;
        if (!turn || message.parent_tool_use_id !== null) return;
        const event = message.event;
        if (event.type === 'message_start') {
          turn.clock?.answer(event.message?.model, event.message?.usage);
          turn.newAnswer = true;
          turn.textBlocks.clear();
          return;
        }
        if (event.type === 'content_block_start') {
          turn.clock?.block(event.index, event.content_block.type);
          if (event.content_block.type === 'text') turn.textBlocks.add(event.index);
          return;
        }
        if (event.type === 'content_block_stop') {
          turn.clock?.blockEnd(event.index);
          // The text before a step is read aloud now, not once the step's input is written and the step done.
          if (turn.textBlocks.delete(event.index) && turn.spoke) this.#emit({ type: 'text-end', turnId: turn.id });
          return;
        }
        if (event.type !== 'content_block_delta' || event.delta.type !== 'text_delta' || !event.delta.text) return;
        // Answers on both sides of a tool call are separate paragraphs, not one run-on line.
        const text = turn.spoke && turn.newAnswer ? `\n\n${event.delta.text}` : event.delta.text;
        turn.spoke = true;
        turn.newAnswer = false;
        turn.clock?.words();
        this.#emit({ type: 'text-delta', turnId: turn.id, text });
        return;
      }
      case 'assistant': {
        // A turn that ended on an API error says why; without it, the person only sees it stop.
        if (!message.error || message.parent_tool_use_id !== null) return;
        const [kind, text] = stopFailureNotice(message.error, this.#words());
        this.#notice(kind, text);
        if (this.#turn) this.#turn.noticed = true;
        return;
      }
      case 'result': {
        const turn = this.#turn;
        if (!turn?.sent) return;
        const names = [message.user_message_uuid, ...(message.user_message_uuids ?? [])].filter(Boolean);
        // The result of a turn the owner stopped names that turn, not this one.
        if (names.length > 0 && !names.some((name) => name === turn.uuid || turn.added.some((a) => a.uuid === name))) {
          return;
        }
        // Words said during the turn that this result did not take in (it ended first) are answered next, in it.
        // A result that names nothing (an older Claude Code) cannot say which words it took in: it ends the turn.
        turn.added = names.length > 0 ? turn.added.filter(({ uuid }) => !names.includes(uuid)) : [];
        if (turn.added.length > 0) return;
        this.#turn = null;
        const failed = message.is_error || message.subtype !== 'success';
        if (failed && !turn.noticed) this.#notice('failed', this.#words().notice.claudeError);
        if (turn.clock) this.#context.timing?.(turn.id, turn.clock.report(message as ResultTiming));
        this.#emit({ type: 'turn-end', turnId: turn.id, reason: failed ? 'failed' : 'completed' });
        void this.#readContext(q);
        return;
      }
      default:
        return;
    }
  }

  /** How full the context is now, for the panel. */
  async #readContext(q: Query): Promise<void> {
    const usage = await q.getContextUsage({ detail: 'summary' }).catch(() => null);
    if (!usage || this.#query !== q) return;
    this.#emit({ type: 'status', model: modelOf(usage.model), context: contextOf(usage) });
  }

  #onEnd(q: Query, failure: unknown): void {
    if (failure && !this.#closed) {
      console.error(`[jarvis] Claude Code ended in ${this.#context.conversationId}:`, failure);
    }
    // Ended on purpose (a restart, a stop or the end of the conversation).
    if (this.#query !== q) return;
    this.#inbox?.close();
    this.#query = null;
    this.#inbox = null;
    if (this.#closed) return;
    const turn = this.#turn;
    // A resume that fails before the session starts (the history is gone) starts a fresh session instead.
    if (!this.#started && this.#resuming) {
      this.#resuming = false;
      this.#sessionId = randomUUID();
      if (turn?.sent) {
        this.#start();
        this.#hand(turn);
        for (const added of turn.added) this.#handAdded(added);
      }
      return;
    }
    if (turn) {
      this.#turn = null;
      if (!turn.noticed) this.#notice('stopped', this.#words().notice.stopped);
      this.#emit({ type: 'turn-end', turnId: turn.id, reason: 'failed' });
    }
    // The next message starts it again, resuming the same session.
    if (this.#started) this.#resuming = true;
  }

  #hooks(): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
    const askSeconds = Math.ceil(this.#options.askTimeoutMs / 1000);
    const hook = (callback: (input: HookInput) => Promise<HookJSONOutput>, timeout = 15): HookCallbackMatcher[] => [
      { hooks: [(input) => callback(input)], timeout },
    ];
    return {
      SessionStart: hook(() => this.#sessionStart()),
      // The language is told with each message, so a new pick in the settings window holds from the next one.
      UserPromptSubmit: hook(async () => ({
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext: languageInstruction(this.#context.language(), this.#context.assistant?.()),
        },
      })),
      // AskUserQuestion holds up to four questions, asked one after another.
      PreToolUse: hook((input) => this.#preToolUse(input), askSeconds * MAX_QUESTIONS + 30),
      PostToolUse: hook(async (input) => this.#toolEnd(input)),
      PostToolUseFailure: hook(async (input) => this.#toolEnd(input)),
      PermissionDenied: hook(async (input) => {
        // Auto mode's classifier stopped a step. It cannot be undone from here, so the person is only told.
        if (input.hook_event_name === 'PermissionDenied') {
          this.#notice('blocked', blockedMessage(input.tool_name, input.tool_input, this.#words()));
        }
        return {};
      }),
      // Only while the turns are traced: the effort a turn ran at, also when it took no step.
      ...(this.#context.measuring?.()
        ? {
            Stop: hook(async (input) => {
              if (input.hook_event_name === 'Stop') this.#turn?.clock?.effort(input.effort);
              return {};
            }),
          }
        : {}),
    };
  }

  /** The entries last warned about, so the same warning is not shown again. */
  #unread = '';

  /** What the owner always loads, as SessionStart's context; a warning names whatever could not be read. */
  async #sessionStart(): Promise<HookJSONOutput> {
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

  async #preToolUse(input: HookInput): Promise<HookJSONOutput> {
    if (input.hook_event_name !== 'PreToolUse') return {};
    const toolName = input.tool_name;
    if (!input.agent_id) {
      this.#turn?.clock?.effort(input.effort);
      this.#turn?.clock?.stepStart(input.tool_use_id, toolName);
    }
    if (toolName === ASK_USER_QUESTION) return this.#answerQuestions(input.tool_input);
    this.#toolPhase('start', toolName, input.tool_input);
    // A tool of an added server (or a plugin's) asks before each call unless the owner let it run without
    // asking, whatever the mode: auto mode's classifier would otherwise decide for it. Read now, so a change
    // in the settings window or a 「常に許可」 holds from the next call.
    if (!isMcpTool(toolName) || isJarvisTool(toolName)) return {};
    if (this.#permissions().allows(toolName)) return allowNow();
    // In bypassPermissions ("never ask") the card is asked here, so the answer never rests on Claude Code passing a
    // hook's "ask" on to canUseTool in that mode (the SDK says it does not consult canUseTool there).
    if (this.#permissionModeStarted === 'bypassPermissions') {
      return (await this.#askToRun(toolName, input.tool_input)) ? allowNow() : deny('The owner did not allow this.');
    }
    return askFirst();
  }

  async #toolEnd(input: HookInput): Promise<HookJSONOutput> {
    if (input.hook_event_name !== 'PostToolUse' && input.hook_event_name !== 'PostToolUseFailure') return {};
    if (!input.agent_id) this.#turn?.clock?.stepEnd(input.tool_use_id);
    if (input.tool_name !== ASK_USER_QUESTION) this.#toolPhase('end', input.tool_name, input.tool_input);
    return {};
  }

  /** A step Claude Code wants to take that no rule allows: asked on the card and by voice. */
  readonly #canUseTool: CanUseTool = async (toolName, input): Promise<PermissionResult> => {
    if (toolName === ASK_USER_QUESTION) {
      // Answered in PreToolUse already; should it come here, it is asked the same way.
      const output = (await this.#answerQuestions(input)) as {
        hookSpecificOutput?: {
          permissionDecision?: string;
          permissionDecisionReason?: string;
          updatedInput?: Record<string, unknown>;
        };
      };
      const answered = output.hookSpecificOutput;
      return answered?.permissionDecision === 'allow' && answered.updatedInput
        ? { behavior: 'allow', updatedInput: answered.updatedInput }
        : { behavior: 'deny', message: reasonOf(output) ?? 'The owner did not answer.' };
    }
    return (await this.#askToRun(toolName, input))
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: 'The owner did not allow this.' };
  };

  /** Asks the owner on the card whether the step may run; anything but a clear allow is a no. */
  async #askToRun(toolName: string, input: unknown): Promise<boolean> {
    const request = permissionRequest(toolName, input, this.#words());
    // A tool the owner can set in the settings window can also be let run from now on, from the card.
    const settable = this.#permissions().find(toolName) !== null;
    if (settable) request.options = alwaysOptions(this.#words());
    const choice = await this.#context.ask(request);
    if (settable && choice === ALWAYS) this.#permissions().allowAlways(toolName);
    // No, no answer in time or a stopped turn is a no.
    return choice === ALLOW || (settable && choice === ALWAYS);
  }

  #permissions(): ToolPermissions {
    return this.#options.permissions ?? new ToolPermissions({ extensions: this.#options.extensions });
  }

  /**
   * An MCP server's request for input, asked on the card. A page to open (a sign-in) is opened only on the owner's
   * yes; a form is one form card, filled in and sent there. No answer in time cancels it.
   */
  async #answerElicitation(elicitation: Elicitation | null): Promise<ElicitationResult> {
    if (!elicitation) return { action: 'decline' };
    const w = this.#words();
    const server = this.#permissions()
      .servers()
      .find((each) => each.name === elicitation.server);
    const steps = elicitationSteps(elicitation, server?.label ?? elicitation.server, w);
    if (steps.kind === 'refuse') {
      this.#notice('blocked', steps.message);
      return { action: 'decline' };
    }
    if (steps.kind === 'page') {
      const choice = await this.#context.ask(steps.request);
      if (choice === null) return { action: 'cancel' };
      if (choice !== ALLOW) return { action: 'decline' };
      const opened = (await this.#options.openUrl?.(steps.url).catch(() => false)) ?? false;
      if (!opened) {
        this.#notice('failed', w.elicit.notOpened(server?.label ?? elicitation.server));
        return { action: 'cancel' };
      }
      return { action: 'accept' };
    }
    const answer = this.#context.askForm
      ? await this.#context.askForm(steps.request)
      : { choice: await this.#context.ask(steps.request) };
    if (answer.choice === null) return { action: 'cancel' };
    const content = elicitationContent(steps.fields, answer.choice, answer.values ?? {});
    if (content === null) return { action: 'decline' };
    return { action: 'accept', content: content as ElicitationResult['content'] };
  }

  /** A step the panel shows as "working…", with what it does in a few words. Drawing on the panel is no step. */
  #toolPhase(phase: 'start' | 'end', toolName: string, input: unknown): void {
    const turnId = this.#turn?.id;
    if (!turnId || !toolName || drawsOnPanel(toolName)) return;
    this.#emit({ type: 'tool', turnId, phase, name: toolName, label: toolLabel(toolName, input, this.#words()) });
  }

  /**
   * Claude Code's AskUserQuestion, asked one question at a time on screen and by voice. The answers go back as
   * the tool's input. A question nobody answered stops the tool.
   */
  async #answerQuestions(toolInput: unknown): Promise<HookJSONOutput> {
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

  #emit(event: HarnessEvent): void {
    this.#context.emit(event);
  }

  /** The owner's words in the language they picked, read afresh each time it changes. */
  #words(): Words {
    return wordsFor(this.#context.language());
  }

  #notice(kind: NoticeKind, message: string): void {
    this.#emit({ type: 'notice', kind, message });
  }
}

/** The settings Jarvis gives its Claude Code, above the work folder's own. */
export function claudeSettings(
  auth: ClaudeAuth = 'subscription',
  permissionMode: PermissionMode = 'auto',
): Record<string, unknown> {
  return {
    // The wrapper's own tools only draw UI, so they never need a question. Which other MCP tools run without one
    // is decided at each call (PreToolUse, tool-permissions.ts), so a change holds without a restart.
    permissions: { allow: [`mcp__${JARVIS_MCP}`] },
    autoCompactWindow: AUTO_COMPACT_WINDOW,
    env: {
      // The owner's own settings may turn Agent Teams on; Jarvis's Claude Code never uses it.
      CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '0',
      // Code Mode, always on: an SDK app gets it only from the env of these settings, never from its own environment.
      CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1',
    },
    // Only while the owner picked the API key: Claude Code reads it from the macOS Keychain itself. The settings
    // hold the command, never the key, and without it Claude Code uses the owner's own login (the subscription).
    ...(auth === 'api-key' ? { apiKeyHelper: API_KEY_HELPER } : {}),
    // The owner picked auto mode in Jarvis, so Claude Code's own opt-in about it is answered here. Only these
    // settings say so, not the owner's own.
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
function allowNow(): HookJSONOutput {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      permissionDecisionReason: 'The owner lets this tool run without asking.',
    },
  };
}

function askFirst(): HookJSONOutput {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: 'The owner asked to be asked before each call of this tool.',
    },
  };
}

/** The reason a PreToolUse answer gives for its deny, if it gives one. */
function reasonOf(output: { hookSpecificOutput?: { permissionDecisionReason?: string } }): string | undefined {
  return output.hookSpecificOutput?.permissionDecisionReason;
}

function deny(reason: string): HookJSONOutput {
  return {
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  };
}

/** The model Claude Code names, with the name the panel shows. */
export function modelOf(id: unknown): ModelInfo | null {
  if (typeof id !== 'string' || !id) return null;
  return { id, name: claudeModelLabel(id) };
}

/** How full the context is, from Claude Code's own count. */
export function contextOf(usage: {
  totalTokens?: unknown;
  maxTokens?: unknown;
  percentage?: unknown;
}): ContextUse | null {
  const size = usage.maxTokens;
  if (typeof size !== 'number' || !(size > 0)) return null;
  const used = typeof usage.totalTokens === 'number' && usage.totalTokens > 0 ? usage.totalTokens : 0;
  const percent = typeof usage.percentage === 'number' ? Math.round(usage.percentage) : Math.round((used / size) * 100);
  return { used, size, percent: Math.min(100, Math.max(0, percent)) };
}

/** The rows and largest items of Claude Code's context usage, for the context window. Deferred rows are left out. */
export function contextDetailOf(usage: {
  totalTokens?: unknown;
  maxTokens?: unknown;
  percentage?: unknown;
  model?: unknown;
  categories?: { id?: string; name: string; tokens: number; kind: string }[];
  mcpTools?: { serverName: string; tokens: number; isLoaded?: boolean }[];
  memoryFiles?: { path: string; tokens: number }[];
  skills?: { skillFrontmatter: { name: string; tokens: number }[] };
  agents?: { agentType: string; tokens: number }[];
}): ContextDetail | null {
  const use = contextOf(usage);
  if (!use) return null;
  const parts = (usage.categories ?? [])
    .filter((row): row is typeof row & { kind: 'used' | 'buffer' | 'free' } =>
      ['used', 'buffer', 'free'].includes(row.kind),
    )
    .filter((row) => row.tokens > 0)
    .map((row) => ({ id: row.id ?? row.name, name: row.name, tokens: row.tokens, kind: row.kind }))
    .sort((a, b) => b.tokens - a.tokens);
  const servers = new Map<string, number>();
  for (const tool of usage.mcpTools ?? []) {
    if (tool.isLoaded === false) continue;
    servers.set(tool.serverName, (servers.get(tool.serverName) ?? 0) + tool.tokens);
  }
  const items: ContextDetail['items'] = [
    ...[...servers].map(([name, tokens]) => ({ group: 'mcp' as const, name, tokens })),
    ...(usage.memoryFiles ?? []).map((file) => ({
      group: 'memory' as const,
      name: file.path.split(/[\\/]/).at(-1) ?? file.path,
      tokens: file.tokens,
    })),
    ...(usage.skills?.skillFrontmatter ?? []).map((skill) => ({
      group: 'skill' as const,
      name: skill.name,
      tokens: skill.tokens,
    })),
    ...(usage.agents ?? []).map((agent) => ({ group: 'agent' as const, name: agent.agentType, tokens: agent.tokens })),
  ]
    .filter((item) => item.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, CONTEXT_ITEMS);
  return { ...use, model: typeof usage.model === 'string' ? usage.model : null, parts, items };
}

/** How many of the largest things the context window lists. */
const CONTEXT_ITEMS = 12;

/** What the person is told when a turn ends on an API error (an assistant message's `error`). */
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

const SYSTEM_PROMPT_FILE = 'system-prompt.json';

function readAppend(path: string): string | null {
  try {
    const kept = JSON.parse(readFileSync(path, 'utf8')) as { append?: unknown };
    return typeof kept.append === 'string' ? kept.append : null;
  } catch {
    return null;
  }
}

const COMPACT_AT_TOKENS = 200_000;
const CLAUDE_CODE_SUMMARY_BUFFER = 33_000;
export const AUTO_COMPACT_WINDOW = COMPACT_AT_TOKENS + CLAUDE_CODE_SUMMARY_BUFFER;

export function mcpConfig(
  mcp: { url: string; token: string },
  added: readonly McpServerEntry[],
  fromPlugins: Record<string, unknown> = {},
  kept: ReadonlySet<string> = new Set(),
  launchers: Record<string, string> = {},
): unknown {
  // The plugins' first, so a server the owner added under the same name wins, and the jarvis server always does.
  const servers: Record<string, unknown> = { ...fromPlugins };
  // Claude Code fills each ${NAME} from its environment, so the keys never pass through the wrapper's files. A
  // server naming a variable kept in Jarvis goes through its launcher instead: for stdio the script that starts it,
  // for http and sse the headersHelper that prints the headers naming one.
  const namesKept = (text: string) => [...text.matchAll(VARIABLE)].some((match) => kept.has(match[1] ?? ''));
  for (const entry of added) {
    const launcher = launchers[entry.name];
    if (entry.type === 'stdio') {
      servers[entry.name] = {
        type: 'stdio',
        command: launcher ?? entry.command,
        args: launcher ? [] : (entry.args ?? []),
        env: Object.fromEntries(
          (entry.env ?? []).filter((name) => !kept.has(name)).map((name) => [name, `\${${name}}`]),
        ),
      };
      continue;
    }
    const headers = Object.fromEntries(Object.entries(entry.headers ?? {}).filter(([, value]) => !namesKept(value)));
    // The values the owner typed in the settings window before variables: Claude Code reads them from the Keychain.
    const helper = launcher ?? (entry.secretHeaders?.length ? headersHelper(entry.name) : undefined);
    servers[entry.name] = { type: entry.type, url: entry.url, headers, ...(helper ? { headersHelper: helper } : {}) };
  }
  servers[JARVIS_MCP] = { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } };
  return { mcpServers: servers };
}

/**
 * Variables Claude Code is not given: those that would make it use something other than the subscription signed
 * in here, the wrapper's own, any other provider's key (`*_API_KEY`, set for Pi or Jev), and the owner's own
 * Code Mode switch, so it can never turn off the Code Mode Jarvis's settings always turn on.
 */
function leftOut(key: string): boolean {
  return !passesToServer(key) || key.endsWith('_API_KEY') || key === 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE';
}

/**
 * The OTEL_* variables are the wrapper's: the collector they name and its headers (its key) never reach Claude Code,
 * nor the switches that would put what was said, the tools' input and output or the API's bodies in its telemetry,
 * not even for an MCP server that names one. While the turns are traced, Claude Code sends its own traces to the
 * wrapper (tracingEnv), which sends them on.
 */
function forTelemetry(key: string): boolean {
  return key.startsWith('OTEL_');
}

/**
 * What Claude Code is given while the turns are traced: its own traces (each interaction, request, tool and hook)
 * go to the wrapper with its MCP token, and on to the owner's collector, with the conversation's id on them, so they
 * can be found beside the wrapper's trace of the turn. Never what was said, and no metrics or logs.
 */
export function tracingEnv(
  conversationId: string,
  mcp: { url: string; token: string },
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const own = env.OTEL_RESOURCE_ATTRIBUTES?.trim();
  const conversation = `jarvis.conversation.id=${encodeURIComponent(conversationId)}`;
  return {
    CLAUDE_CODE_EMIT_STARTUP_TIMING: '1',
    CLAUDE_CODE_ENABLE_TELEMETRY: '1',
    CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: '1',
    OTEL_TRACES_EXPORTER: 'otlp',
    OTEL_METRICS_EXPORTER: 'none',
    OTEL_LOGS_EXPORTER: 'none',
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: new URL(OTEL_RELAY_PATH, mcp.url).href,
    OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: 'http/json',
    OTEL_EXPORTER_OTLP_TRACES_HEADERS: `${OTEL_RELAY_HEADER}=${encodeURIComponent(mcp.token)}`,
    OTEL_RESOURCE_ATTRIBUTES: own ? `${own},${conversation}` : conversation,
  };
}

/**
 * Claude Code's environment, which replaces the wrapper's: the wrapper's own, less the variables above. A
 * variable an added MCP server names (its key, say NOTION_API_KEY) is let through for it, but never one that
 * would change Claude Code's sign-in.
 */
export function claudeEnv(named: ReadonlySet<string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || forTelemetry(key)) continue;
    const forAServer = named.has(key) && passesToServer(key);
    if (forAServer || !leftOut(key)) env[key] = value;
  }
  return {
    ...env,
    // Not Claude Code's own memory: Jarvis's memory is its plugin (plugins.ts). With CLAUDE.md kept out below,
    // Claude Code would not read its own memory back anyway.
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    // No CLAUDE.md, not even the owner's own ~/.claude/CLAUDE.md, which no setting source keeps out.
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    // Not the MCP servers of the owner's claude.ai account either.
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
  };
}

/** Why a message stopped waiting: the owner stopped the turn before Claude Code took the words. */
const STOPPED = 'Stopped before Claude Code took the message';
