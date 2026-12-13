import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  type CanUseTool,
  type ElicitationResult,
  type HookCallbackMatcher,
  type HookEvent,
  type HookInput,
  type HookJSONOutput,
  type ModelInfo as ClaudeModelInfo,
  type Options,
  type PermissionResult,
  type Query,
  query as sdkQuery,
  type SDKMessage,
  type SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';

import { type Effort, EFFORTS, isEffort } from '../../src/effort.ts';
import { VARIABLE } from '../../src/header-value.ts';
import type { PromptImage } from '../../src/images.ts';
import type { PermissionMode } from '../../src/permission-mode.ts';
import { type AlwaysContext, type AlwaysLoaded, alwaysWarning } from '../always.ts';
import { ALLOW, ALWAYS, alwaysOptions } from '../answers.ts';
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
import type {
  HarnessContext,
  HarnessEvent,
  HarnessSession,
  JudgeRequest,
  ModelChoice,
  TidyRequest,
} from '../harness.ts';
import { languageInstruction } from '../instructions.ts';
import { API_KEY_HELPER } from '../keychain.ts';
import { MCP_TOKEN_FILE, signInHelper } from '../mcp-oauth.ts';
import { headersHelper } from '../mcp-secrets.ts';
import { pluginMcpServers } from '../plugins.ts';
import { OTEL_RELAY_HEADER, OTEL_RELAY_PATH } from '../telemetry.ts';
import { drawsOnPanel, JARVIS_MCP, toolLabel } from '../tool-labels.ts';
import { ToolPermissions } from '../tool-permissions.ts';
import { launcherScripts, shellWord, writeLaunchers } from '../variables.ts';
import { type Words, wordsFor } from '../words/index.ts';
import { type Elicitation, elicitationContent, elicitationOf, elicitationSteps } from './elicitation.ts';
import { forgetImages, imagesFolder, removeImages, saveImages, withImagePaths } from './images.ts';
import { neverRun, type OutsideRule, ruleAllows, rulesFor } from './outside-commands.ts';
import { blockedMessage, outsideChoices, outsideRequest, permissionRequest, toolQuestions } from './questions.ts';
import { type CommandSandbox, fileToolPermissions, runsOutsideSandbox, secretVariables } from './sandbox.ts';
import { ClaudeTidier, type TidierQuery } from './tidier.ts';
import { type ResultTiming, TurnClock } from './turn-clock.ts';

export function skillsFolder(workDir: string): string {
  return join(workDir, '.claude', 'skills');
}

const MAX_QUESTIONS = 4;

const ASK_USER_QUESTION = 'AskUserQuestion';

const BASH = 'Bash';

export const COMMAND_TOOLS = [BASH, 'Monitor', 'PowerShell'];

export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => Query;

export interface ClaudeCodeOptions {
  claudeBin: string;
  dataDir: string;
  workDir: string;
  instructions: string;
  always?: AlwaysContext;
  model?: string;
  models?: readonly ModelChoice[];
  pluginDirs?: readonly string[];
  plugins?: { dirs(): string[] };
  extensions?: { extensions(): Extensions };
  signIn?: { needsSignIn(entry: McpServerEntry): boolean };
  permissions?: ToolPermissions;
  openUrl?: (url: string) => Promise<boolean>;
  actionTimeoutMs: number;
  permissionMode?: PermissionMode;
  setup?: ClaudeSetup;
  readable?: () => readonly string[];
  home?: string;
  query?: QueryFn;
  now?: () => number;
}

export interface ClaudeSetup {
  auth(): ClaudeAuth;
  permissionMode?(): PermissionMode;
  networkHosts?(): readonly string[];
  outsideCommands?(): readonly OutsideRule[];
  allowOutsideCommand?(rule: OutsideRule): 'added' | 'already' | 'full' | 'invalid';
  check?(): Promise<void>;
}

export type ClaudeAuth = 'subscription' | 'api-key';
export type { PermissionMode };

export class EffortCatalog {
  readonly #levels = new Map<string, readonly Effort[]>();

  get learned(): boolean {
    return this.#levels.size > 0;
  }

  learn(models: readonly ClaudeModelInfo[]): void {
    for (const model of models) {
      const levels = model.supportsEffort === false ? [] : (model.supportedEffortLevels ?? EFFORTS).filter(isEffort);
      for (const id of [model.value, model.resolvedModel]) if (id) this.#levels.set(id, levels);
    }
  }

  levels(model: string | undefined): readonly Effort[] {
    return (model ? this.#levels.get(model) : undefined) ?? EFFORTS;
  }
}

export class ClaudeCodeHarness {
  readonly name = 'claude-code';
  readonly models: readonly ModelChoice[];
  readonly #model: string | undefined;
  readonly #options: ClaudeCodeOptions;
  readonly #efforts = new EffortCatalog();
  readonly #tidier: ClaudeTidier;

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
    this.#tidier = new ClaudeTidier({
      claudeBin: options.claudeBin,
      env: () => claudeEnv(new Set()),
      auth: () => options.setup?.auth() ?? 'subscription',
      ...(options.query ? { query: options.query as TidierQuery } : {}),
    });
  }

  tidy(request: TidyRequest): Promise<string | null> {
    return this.#tidier.tidy(request);
  }

  warmTidy(system: string): void {
    this.#tidier.warm(system);
  }

  defaultModelLabel(w: Words): string {
    return this.#model ? w.model.defaultOf(claudeModelLabel(this.#model)) : w.model.claudeCodeDefault;
  }

  efforts(model: string | null): readonly Effort[] {
    return this.#efforts.levels(model ?? this.#model);
  }

  async start(context: HarnessContext): Promise<HarnessSession> {
    return new ClaudeCodeSession(this.#options, context, this.#efforts);
  }

  forget(conversationId: string): Promise<void> {
    return forgetImages(this.#options.workDir, conversationId);
  }

  async judge({ system, prompt, schema }: JudgeRequest): Promise<unknown> {
    const options = this.#options;
    const auth = options.setup?.auth() ?? 'subscription';
    const model = this.#model ?? options.model;
    const q = (options.query ?? (sdkQuery as QueryFn))({
      prompt: once({
        type: 'user',
        message: { role: 'user', content: prompt },
        parent_tool_use_id: null,
        uuid: randomUUID() as SDKUserMessage['uuid'],
      }),
      options: {
        pathToClaudeCodeExecutable: options.claudeBin,
        cwd: tmpdir(),
        env: claudeEnv(new Set()),
        settingSources: [],
        settings: (auth === 'api-key' ? { apiKeyHelper: API_KEY_HELPER } : {}) as Options['settings'],
        strictMcpConfig: true,
        tools: [],
        persistSession: false,
        systemPrompt: system,
        outputFormat: { type: 'json_schema', schema },
        ...(model ? { model } : {}),
        stderr: (data) => {
          if (data.trim()) console.error(`[claude] ${data.trimEnd()}`);
        },
      },
    });
    try {
      for await (const message of q) {
        if (message.type !== 'result') continue;
        if (message.subtype === 'success' && message.structured_output !== undefined) {
          return message.structured_output;
        }
        throw new Error(`Claude Code gave no answer (${message.subtype})`);
      }
    } finally {
      q.close();
    }
    throw new Error('Claude Code ended without an answer');
  }
}

async function* once(message: SDKUserMessage): AsyncIterable<SDKUserMessage> {
  yield message;
}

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

interface Turn {
  id: string;
  uuid: string;
  text: string;
  sent: boolean;
  spoke: boolean;
  newAnswer: boolean;
  textBlocks: Set<number>;
  noticed: boolean;
  clock?: TurnClock;
  added: { uuid: string; text: string }[];
}

interface Compaction {
  uuid: string;
  bounded: boolean;
  settle(compacted: boolean): void;
}

const COMPACT_COMMAND = '/compact';

class ClaudeCodeSession implements HarnessSession {
  readonly #options: ClaudeCodeOptions;
  readonly #context: HarnessContext;
  readonly #dir: string;
  #sessionId: string;
  #resuming: boolean;
  #query: Query | null = null;
  #inbox: Inbox | null = null;
  #started = false;
  #turn: Turn | null = null;
  #compaction: Compaction | null = null;
  #extensionsSeen = '';
  #model: string | null;
  #modelStarted: string | null = null;
  #effort: Effort | null;
  #effortStarted: Effort | null = null;
  readonly #efforts: EffortCatalog;
  #setupStarted = '';
  #permissionModeStarted: PermissionMode = 'auto';
  #readableStarted = '';
  #closed = false;

  constructor(options: ClaudeCodeOptions, context: HarnessContext, efforts: EffortCatalog) {
    this.#options = options;
    this.#context = context;
    this.#efforts = efforts;
    this.#dir = join(options.dataDir, 'claude-code', context.conversationId);
    this.#sessionId = context.resumeId ?? randomUUID();
    this.#resuming = context.resumeId !== null;
    this.#model = context.model;
    this.#effort = context.effort ?? null;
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
    syncSkills(skillsFolder(options.workDir), extensions.skills);

    const auth = options.setup?.auth() ?? 'subscription';
    const permissionMode = this.#permissionModeNow();
    this.#permissionModeStarted = permissionMode;
    this.#setupStarted = this.#setupNow();
    const pluginDirs = [
      ...new Set([...(options.pluginDirs ?? []), ...(options.plugins?.dirs() ?? []), ...extensions.plugins]),
    ];
    // oxlint-disable-next-line jarvish/no-comments
    // Strict MCP config leaves out the MCP servers plugins bring too, so they are written in here.
    const pluginServers = Object.assign(
      {},
      ...pluginDirs.map((dir) => pluginMcpServers(dir, join(options.dataDir, 'plugin-data'))),
    ) as Record<string, unknown>;
    const kept = new Set((extensions.variables ?? []).map((variable) => variable.name));
    const added = extensions.mcpServers.filter(
      (entry) => entry.type === 'stdio' || entry.signedInAt || !options.signIn?.needsSignIn(entry),
    );
    const signedIn = added.filter((entry) => entry.type !== 'stdio' && entry.signedInAt);
    const runDir = join(this.#dir, 'mcp-run');
    const scripts = {
      ...launcherScripts(
        added.filter((entry) => !signedIn.includes(entry)),
        kept,
      ),
      ...Object.fromEntries(
        signedIn.map((entry) => [
          `${entry.name}.sign-in.sh`,
          {
            server: entry.name,
            script: signInHelper(
              new URL(`/mcp-oauth/${encodeURIComponent(entry.name)}/headers`, this.#context.mcp.url).href,
              join(runDir, MCP_TOKEN_FILE),
            ),
          },
        ]),
      ),
    };
    const paths = writeLaunchers(
      runDir,
      Object.fromEntries(Object.entries(scripts).map(([file, { script }]) => [file, script])),
    );
    if (signedIn.length > 0) {
      writeFileSync(join(runDir, MCP_TOKEN_FILE), `Authorization: Bearer ${this.#context.mcp.token}\n`, {
        mode: 0o600,
      });
    }
    const launchers = Object.fromEntries(
      Object.entries(scripts).map(([file, { server }]) => [server, paths[file] ?? '']),
    );
    const mcpPath = join(this.#dir, 'mcp.json');
    writeFileSync(
      mcpPath,
      JSON.stringify(mcpConfig(this.#context.mcp, added, pluginServers, kept, launchers), null, 2),
      { mode: 0o600 },
    );
    const signInTools = extensions.mcpServers
      .filter((entry) => entry.type !== 'stdio')
      .flatMap((entry) => [`mcp__${entry.name}__authenticate`, `mcp__${entry.name}__complete_authentication`]);
    const variables = new Set(extensions.mcpServers.flatMap(variablesOf).filter((name) => !kept.has(name)));
    this.#modelStarted = this.#model;
    this.#effortStarted = this.#effort;
    const model = this.#model ?? options.model;
    const inbox = new Inbox();
    const env = {
      ...claudeEnv(variables),
      ...(this.#context.measuring?.() ? tracingEnv(this.#context.conversationId, this.#context.mcp) : {}),
    };
    const readableNow = this.#readableNow();
    this.#readableStarted = JSON.stringify(readableNow);
    const readable = [...readableNow, ...pluginDirs];
    const sandbox = this.#context.commands;
    const commands = sandbox
      ? {
          sandbox: sandbox.start({
            home: options.home ?? homedir(),
            workDir: options.workDir,
            hidden: [options.dataDir],
            readable,
            hosts: this.#networkHosts(),
            secretVariables: secretVariables(env, variables),
          }),
          ...(signInTools.length > 0 ? { disallowedTools: signInTools } : {}),
        }
      : { disallowedTools: [...COMMAND_TOOLS, ...signInTools] };

    const sdkOptions: Options = {
      pathToClaudeCodeExecutable: options.claudeBin,
      cwd: options.workDir,
      env,
      settingSources: ['project'],
      settings: claudeSettings(auth, permissionMode, readable) as Options['settings'],
      strictMcpConfig: true,
      ...commands,
      extraArgs: { 'mcp-config': mcpPath },
      permissionMode,
      ...(permissionMode === 'bypassPermissions' ? { allowDangerouslySkipPermissions: true } : {}),
      systemPrompt: {
        type: 'preset',
        preset: 'claude_code',
        append: this.#append(),
        snapshot: true,
      },
      ...(this.#resuming ? { resume: this.#sessionId } : { sessionId: this.#sessionId }),
      ...(model ? { model } : {}),
      ...(this.#effort ? { effort: this.#effort } : {}),
      plugins: pluginDirs.map((path) => ({ type: 'local' as const, path })),
      includePartialMessages: true,
      hooks: this.#hooks(),
      ...(permissionMode === 'bypassPermissions' ? {} : { canUseTool: this.#canUseTool }),
      onElicitation: (request) => this.#answerElicitation(elicitationOf(request)),
      stderr: (data) => {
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
    const base = this.#context.instructions ?? this.#options.instructions;
    const append = [base, this.#options.always?.soul() ?? ''].filter(Boolean).join('\n\n');
    writeFileSync(path, JSON.stringify({ append }), { mode: 0o600 });
    return append;
  }

  async send(turnId: string, text: string, images: readonly PromptImage[] = []): Promise<void> {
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
    turn.text = withImagePaths(text, await this.#saveImages(images));
    await this.#options.setup?.check?.();
    if (this.#turn !== turn) throw new Error(STOPPED);
    if (this.#query && this.#changedSinceStart()) {
      this.#restart();
    }
    if (!this.#query) this.#start();
    this.#hand(turn);
  }

  async add(turnId: string, text: string, images: readonly PromptImage[] = []): Promise<boolean> {
    if (this.#closed || this.#turn?.id !== turnId) return false;
    const paths = await this.#saveImages(images);
    const words = withImagePaths(text, paths);
    const turn = this.#turn;
    if (this.#closed || !turn || turn.id !== turnId) {
      await removeImages(paths);
      return false;
    }
    if (!turn.sent) {
      turn.text = [turn.text, words].filter((part) => part !== '').join('\n\n');
      return true;
    }
    if (!this.#inbox) return false;
    const added = { uuid: randomUUID(), text: words };
    turn.added.push(added);
    this.#handAdded(added);
    return true;
  }

  warm(): void {
    if (this.#closed || this.#turn) return;
    if (this.#query && this.#changedSinceStart()) {
      this.#restart();
    }
    if (!this.#query) this.#start();
  }

  get running(): boolean {
    return this.#query !== null;
  }

  compact(): Promise<boolean> {
    if (this.#closed || this.#compaction) return Promise.resolve(false);
    if (!this.#query) this.#start();
    const uuid = randomUUID();
    return new Promise((settle) => {
      this.#compaction = { uuid, bounded: false, settle };
      this.#inbox?.push({
        type: 'user',
        message: { role: 'user', content: COMPACT_COMMAND },
        parent_tool_use_id: null,
        uuid: uuid as SDKUserMessage['uuid'],
      });
    });
  }

  #settleCompaction(compacted: boolean): void {
    const compaction = this.#compaction;
    this.#compaction = null;
    compaction?.settle(compacted);
  }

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
    const q = this.#query;
    if (!q || !this.#started) return;
    q.setModel(model ?? this.#options.model)
      .then(() => {
        if (this.#query === q && this.#model === model) this.#modelStarted = model;
      })
      .catch(() => {});
  }

  get modelPending(): boolean {
    return this.#model !== this.#modelStarted;
  }

  setEffort(effort: Effort | null): void {
    this.#effort = effort;
    const q = this.#query;
    if (!q || !this.#started) return;
    q.applyFlagSettings({ effortLevel: effort })
      .then(() => {
        if (this.#query === q && this.#effort === effort) this.#effortStarted = effort;
      })
      .catch(() => {});
  }

  get effortPending(): boolean {
    return this.#effort !== this.#effortStarted;
  }

  #changedSinceStart(): boolean {
    return (
      this.#extensionsChanged() ||
      this.#model !== this.#modelStarted ||
      this.#effort !== this.#effortStarted ||
      this.#setupNow() !== this.#setupStarted ||
      JSON.stringify(this.#readableNow()) !== this.#readableStarted
    );
  }

  #readableNow(): readonly string[] {
    return this.#options.readable?.() ?? [];
  }

  async #applyHosts(sandbox: CommandSandbox): Promise<void> {
    const q = this.#query;
    if (!q) return;
    await sandbox.followHosts(this.#networkHosts(), async (settings) => {
      try {
        await q.applyFlagSettings({ sandbox: settings } as Parameters<Query['applyFlagSettings']>[0]);
        return true;
      } catch {
        return false;
      }
    });
  }

  #networkHosts(): readonly string[] {
    return this.#options.setup?.networkHosts?.() ?? [];
  }

  #setupNow(): string {
    return `${this.#options.setup?.auth() ?? 'subscription'} ${this.#permissionModeNow()}`;
  }

  #permissionModeNow(): PermissionMode {
    return (
      this.#context.permissionMode ?? this.#options.setup?.permissionMode?.() ?? this.#options.permissionMode ?? 'auto'
    );
  }

  #extensionsChanged(): boolean {
    const extensions = this.#options.extensions?.extensions() ?? NO_EXTENSIONS;
    return this.#fingerprint(extensions) !== this.#extensionsSeen;
  }

  #fingerprint(extensions: Extensions): string {
    const servers = extensions.mcpServers.map(({ allowed: _allowed, ...server }) => server);
    return (
      fingerprint({ ...extensions, mcpServers: servers }) +
      JSON.stringify(
        extensions.mcpServers.filter((entry) => this.#options.signIn?.needsSignIn(entry)).map(({ name }) => name),
      ) +
      JSON.stringify(this.#options.plugins?.dirs() ?? []) +
      (this.#options.always?.fingerprint() ?? '')
    );
  }

  #restart(): void {
    if (this.#started) this.#resuming = true;
    this.#stopClaude();
  }

  #stopClaude(): void {
    const q = this.#query;
    const inbox = this.#inbox;
    this.#query = null;
    this.#inbox = null;
    inbox?.close();
    q?.close();
    this.#settleCompaction(false);
  }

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
    const receipt = await q?.interrupt().catch(() => {
      if (this.#query === q) this.#restart();
      return undefined;
    });
    /* oxlint-disable jarvish/no-comments */
    // Words said during the turn that it had not taken in yet would still run after the stop, answering nobody:
    // starting Claude Code again on the same session drops them.
    /* oxlint-enable jarvish/no-comments */
    if (receipt?.still_queued?.some((uuid) => added.has(uuid)) && this.#query === q) this.#restart();
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#stopClaude();
  }

  #imagesFolder(): string {
    return imagesFolder(this.#options.workDir, this.#context.conversationId);
  }

  #saveImages(images: readonly PromptImage[]): Promise<string[]> {
    return saveImages(this.#imagesFolder(), images);
  }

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
          if (!this.#efforts.learned)
            q.supportedModels()
              .then((models) => this.#efforts.learn(models))
              .catch(() => {});
          this.#emit({ type: 'status', model: modelOf(message.model), context: null });
        }
        if (message.subtype === 'compact_boundary' && this.#compaction) this.#compaction.bounded = true;
        return;
      case 'stream_event': {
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
          if (turn.textBlocks.delete(event.index) && turn.spoke) this.#emit({ type: 'text-end', turnId: turn.id });
          return;
        }
        if (event.type !== 'content_block_delta' || event.delta.type !== 'text_delta' || !event.delta.text) return;
        const text = turn.spoke && turn.newAnswer ? `\n\n${event.delta.text}` : event.delta.text;
        turn.spoke = true;
        turn.newAnswer = false;
        turn.clock?.words();
        this.#emit({ type: 'text-delta', turnId: turn.id, text });
        return;
      }
      case 'assistant': {
        if (!message.error || message.parent_tool_use_id !== null) return;
        const [kind, text] = stopFailureNotice(message.error, this.#words());
        this.#notice(kind, text);
        if (this.#turn) this.#turn.noticed = true;
        return;
      }
      case 'result': {
        const names = [message.user_message_uuid, ...(message.user_message_uuids ?? [])].filter(Boolean);
        const compaction = this.#compaction;
        if (compaction && names.includes(compaction.uuid)) {
          this.#settleCompaction(compaction.bounded);
          void this.#readContext(q);
          return;
        }
        const turn = this.#turn;
        if (!turn?.sent) return;
        if (names.length > 0 && !names.some((name) => name === turn.uuid || turn.added.some((a) => a.uuid === name))) {
          return;
        }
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

  async #readContext(q: Query): Promise<void> {
    const usage = await q.getContextUsage({ detail: 'summary' }).catch(() => null);
    if (!usage || this.#query !== q) return;
    this.#emit({ type: 'status', model: modelOf(usage.model), context: contextOf(usage) });
  }

  #onEnd(q: Query, failure: unknown): void {
    if (failure && !this.#closed) {
      console.error(`[jarvis] Claude Code ended in ${this.#context.conversationId}:`, failure);
    }
    if (this.#query !== q) return;
    this.#inbox?.close();
    this.#query = null;
    this.#inbox = null;
    this.#settleCompaction(false);
    if (this.#closed) return;
    const turn = this.#turn;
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
    if (this.#started) this.#resuming = true;
  }

  #hooks(): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
    const actionSeconds = Math.ceil((this.#context.actionTimeoutMs ?? this.#options.actionTimeoutMs) / 1000);
    const hook = (callback: (input: HookInput) => Promise<HookJSONOutput>, timeout = 15): HookCallbackMatcher[] => [
      { hooks: [(input) => callback(input)], timeout },
    ];
    return {
      SessionStart: hook(() => this.#sessionStart()),
      UserPromptSubmit: hook(async () => ({
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext: languageInstruction(this.#context.language(), this.#context.assistant?.()),
        },
      })),
      PreToolUse: hook((input) => this.#preToolUse(input), actionSeconds * MAX_QUESTIONS + 30),
      PostToolUse: hook(async (input) => this.#toolEnd(input)),
      PostToolUseFailure: hook(async (input) => this.#toolEnd(input)),
      PermissionDenied: hook(async (input) => {
        if (input.hook_event_name === 'PermissionDenied') {
          this.#notice('blocked', blockedMessage(input.tool_name, input.tool_input, this.#words()));
        }
        return {};
      }),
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

  #unread = '';

  async #sessionStart(): Promise<HookJSONOutput> {
    const always = this.#options.always;
    if (!always) return {};
    const loaded = await always.load(this.#context.conversationId).catch((error: unknown): AlwaysLoaded => ({
      text: '',
      failed: [{ why: { kind: 'error', message: String(error) } }],
    }));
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
    const sandbox = this.#context.commands;
    if (toolName === BASH && sandbox) {
      const never = neverRun(commandOf(input.tool_input), this.#options.home ?? homedir());
      if (never) {
        this.#notice('blocked', this.#words().neverRun(never.what));
        return deny('Jarvis never runs this command, whatever the user allowed.');
      }
      await this.#applyHosts(sandbox);
      if (runsOutsideSandbox(toolName, input.tool_input)) return this.#askOutside(input.tool_input);
    }
    if (!isMcpTool(toolName) || isJarvisTool(toolName)) return {};
    if (this.#permissions().allows(toolName)) return allowNow();
    if (this.#permissionModeStarted === 'bypassPermissions') {
      return (await this.#askToRun(toolName, input.tool_input)) ? allowNow() : deny('The owner did not allow this.');
    }
    return askFirst();
  }

  async #askOutside(toolInput: unknown): Promise<HookJSONOutput> {
    const command = commandOf(toolInput);
    const setup = this.#options.setup;
    if (setup?.outsideCommands?.().some((rule) => ruleAllows(rule, command))) {
      return allowNow('The user always allows this command outside the sandbox.');
    }
    const w = this.#words();
    const choices = setup?.allowOutsideCommand ? outsideChoices(rulesFor(command)) : [];
    const choice = await this.#context.action(outsideRequest(toolInput, w, choices));
    const always = choices.find((each) => each.id === choice);
    if (always && setup?.allowOutsideCommand?.(always.rule) === 'full') this.#notice('failed', w.outsideListFull);
    return choice === ALLOW || always
      ? allowNow('The user allowed this command to run outside the sandbox.')
      : deny('The user did not allow this command to run outside the sandbox.');
  }

  async #toolEnd(input: HookInput): Promise<HookJSONOutput> {
    if (input.hook_event_name !== 'PostToolUse' && input.hook_event_name !== 'PostToolUseFailure') return {};
    if (!input.agent_id) this.#turn?.clock?.stepEnd(input.tool_use_id);
    if (input.tool_name !== ASK_USER_QUESTION) this.#toolPhase('end', input.tool_name, input.tool_input);
    return {};
  }

  readonly #canUseTool: CanUseTool = async (toolName, input): Promise<PermissionResult> => {
    if (toolName === ASK_USER_QUESTION) {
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

  async #askToRun(toolName: string, input: unknown): Promise<boolean> {
    const request = permissionRequest(toolName, input, this.#words());
    const settable = this.#permissions().find(toolName) !== null;
    if (settable) request.options = alwaysOptions(this.#words());
    const choice = await this.#context.action(request);
    if (settable && choice === ALWAYS) this.#permissions().allowAlways(toolName);
    return choice === ALLOW || (settable && choice === ALWAYS);
  }

  #permissions(): ToolPermissions {
    return this.#options.permissions ?? new ToolPermissions({ extensions: this.#options.extensions });
  }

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
      const choice = await this.#context.action(steps.request);
      if (choice === null) return { action: 'cancel' };
      if (choice !== ALLOW) return { action: 'decline' };
      const opened = (await this.#options.openUrl?.(steps.url).catch(() => false)) ?? false;
      if (!opened) {
        this.#notice('failed', w.elicit.notOpened(server?.label ?? elicitation.server));
        return { action: 'cancel' };
      }
      return { action: 'accept' };
    }
    const answer = this.#context.actionForm
      ? await this.#context.actionForm(steps.request)
      : { choice: await this.#context.action(steps.request) };
    if (answer.choice === null) return { action: 'cancel' };
    const content = elicitationContent(steps.fields, answer.choice, answer.values ?? {});
    if (content === null) return { action: 'decline' };
    return { action: 'accept', content: content as ElicitationResult['content'] };
  }

  #toolPhase(phase: 'start' | 'end', toolName: string, input: unknown): void {
    const turnId = this.#turn?.id;
    if (!turnId || !toolName || drawsOnPanel(toolName)) return;
    this.#emit({ type: 'tool', turnId, phase, name: toolName, label: toolLabel(toolName, input, this.#words()) });
  }

  async #answerQuestions(toolInput: unknown): Promise<HookJSONOutput> {
    const questions = toolQuestions(toolInput);
    if (!questions) return deny('Jarvis could not read the question.');
    const answers: Record<string, string> = {};
    for (const question of questions) {
      const choice = await this.#context.action(question.request);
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

  #words(): Words {
    return wordsFor(this.#context.language());
  }

  #notice(kind: NoticeKind, message: string): void {
    this.#emit({ type: 'notice', kind, message });
  }
}

export function claudeSettings(
  auth: ClaudeAuth = 'subscription',
  permissionMode: PermissionMode = 'auto',
  readable: readonly string[] = [],
): Record<string, unknown> {
  return {
    permissions: { allow: [`mcp__${JARVIS_MCP}`], ...fileToolPermissions(readable) },
    autoCompactWindow: AUTO_COMPACT_WINDOW,
    env: {
      CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '0',
      CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1',
    },
    ...(auth === 'api-key' ? { apiKeyHelper: API_KEY_HELPER } : {}),
    ...(permissionMode === 'auto' ? { skipAutoPermissionPrompt: true } : {}),
  };
}

function isMcpTool(toolName: string): boolean {
  return toolName.startsWith('mcp__');
}

function isJarvisTool(toolName: string): boolean {
  return toolName === `mcp__${JARVIS_MCP}` || toolName.startsWith(`mcp__${JARVIS_MCP}__`);
}

function commandOf(toolInput: unknown): string {
  const command = toolInput && typeof toolInput === 'object' ? (toolInput as Record<string, unknown>).command : null;
  return typeof command === 'string' ? command : '';
}

function allowNow(reason = 'The owner lets this tool run without asking.'): HookJSONOutput {
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      permissionDecisionReason: reason,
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

function reasonOf(output: { hookSpecificOutput?: { permissionDecisionReason?: string } }): string | undefined {
  return output.hookSpecificOutput?.permissionDecisionReason;
}

function deny(reason: string): HookJSONOutput {
  return {
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  };
}

export function modelOf(id: unknown): ModelInfo | null {
  if (typeof id !== 'string' || !id) return null;
  return { id, name: claudeModelLabel(id) };
}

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

const CONTEXT_ITEMS = 12;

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
  const servers: Record<string, unknown> = { ...fromPlugins };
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
    const helper = launcher ? shellWord(launcher) : entry.secretHeaders?.length ? headersHelper(entry.name) : undefined;
    servers[entry.name] = { type: entry.type, url: entry.url, headers, ...(helper ? { headersHelper: helper } : {}) };
  }
  servers[JARVIS_MCP] = { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } };
  return { mcpServers: servers };
}

function leftOut(key: string): boolean {
  return !passesToServer(key) || key.endsWith('_API_KEY') || key === 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE';
}

function forTelemetry(key: string): boolean {
  return key.startsWith('OTEL_');
}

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

export function claudeEnv(named: ReadonlySet<string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || forTelemetry(key)) continue;
    const forAServer = named.has(key) && passesToServer(key);
    if (forAServer || !leftOut(key)) env[key] = value;
  }
  return {
    ...env,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
  };
}

const STOPPED = 'Stopped before Claude Code took the message';
