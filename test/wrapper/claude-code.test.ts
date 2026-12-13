import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type {
  HookCallbackMatcher,
  HookEvent,
  HookJSONOutput,
  Options,
  PermissionResult,
  Query,
  SDKMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PermissionMode } from '../../src/permission-mode.ts';
import type { AlwaysContext, AlwaysLoaded } from '../../wrapper/always.ts';
import { ALLOW, ALWAYS, alwaysOptions, DENY, permissionOptions } from '../../wrapper/answers.ts';
import { SEND } from '../../wrapper/claude-code/elicitation.ts';
import {
  ClaudeCodeHarness,
  claudeEnv,
  type ClaudeSetup,
  skillsFolder,
  tracingEnv,
} from '../../wrapper/claude-code/harness.ts';
import { blockedMessage, permissionQuestion, permissionRequest } from '../../wrapper/claude-code/questions.ts';
import { CommandSandbox } from '../../wrapper/claude-code/sandbox.ts';
import type { ModelChoice } from '../../wrapper/events.ts';
import type { Extensions, McpServerEntry } from '../../wrapper/extensions.ts';
import { API_KEY_HELPER } from '../../wrapper/keychain.ts';
import { Setup as OwnerSetup } from '../../wrapper/setup.ts';
import { traceIdOf, type Traces } from '../../wrapper/telemetry.ts';
import { ToolPermissions } from '../../wrapper/tool-permissions.ts';
import { en, ja } from '../../wrapper/words/index.ts';
import { clientHeaders, collector, eventsOf, HOST, type Setup, setup, waitFor } from './helpers.ts';

const variable = (name: string) => `\${${name}}`;

class FakeClaude {
  readonly options: Options;
  readonly taken: SDKUserMessage[] = [];
  closed = false;
  interrupted = 0;
  receipt: { still_queued: string[] } | undefined = undefined;
  models: (string | undefined)[] = [];
  failSetModel = false;
  efforts: (string | null | undefined)[] = [];
  flags: Record<string, unknown>[] = [];
  failEffort = false;
  catalog: unknown[] = [];
  usage: unknown = null;
  #out: (SDKMessage | Error | null)[] = [];
  #waiting: (() => void) | null = null;

  constructor(prompt: AsyncIterable<SDKUserMessage>, options: Options) {
    this.options = options;
    void (async () => {
      for await (const message of prompt) this.taken.push(message);
    })();
  }

  query(): Query {
    const next = async (): Promise<IteratorResult<SDKMessage, void>> => {
      for (;;) {
        if (this.closed) return { value: undefined, done: true };
        const item = this.#out.shift();
        if (item === null) {
          this.closed = true;
          return { value: undefined, done: true };
        }
        if (item instanceof Error) {
          this.closed = true;
          throw item;
        }
        if (item) return { value: item, done: false };
        await new Promise<void>((resolve) => {
          this.#waiting = resolve;
        });
      }
    };
    const end = async (): Promise<IteratorResult<SDKMessage, void>> => {
      this.closed = true;
      this.#wake();
      return { value: undefined, done: true };
    };
    const q = {
      next,
      return: end,
      throw: end,
      [Symbol.asyncIterator]: () => q,
      interrupt: async () => {
        this.interrupted += 1;
        return this.receipt;
      },
      setModel: async (model?: string) => {
        if (this.failSetModel) throw new Error('cannot switch now');
        this.models.push(model);
      },
      applyFlagSettings: async (settings: { effortLevel?: string | null }) => {
        if (this.failEffort) throw new Error('cannot change effort now');
        if ('effortLevel' in settings) this.efforts.push(settings.effortLevel);
        else this.flags.push(settings);
      },
      supportedModels: async () => this.catalog,
      getContextUsage: async () => this.usage,
      close: () => {
        this.closed = true;
        this.#wake();
      },
    };
    return q as unknown as Query;
  }

  #wake() {
    const waiting = this.#waiting;
    this.#waiting = null;
    waiting?.();
  }

  emit(message: Record<string, unknown>) {
    this.#out.push(message as unknown as SDKMessage);
    this.#wake();
  }

  end(error: Error | null = null) {
    this.#out.push(error);
    this.#wake();
  }

  init(sessionId = this.sessionId, model = 'claude-opus-5-5') {
    this.emit({ type: 'system', subtype: 'init', session_id: sessionId, model });
  }

  get sessionId(): string {
    return (this.options.resume ?? this.options.sessionId) as string;
  }

  say(text: string, parent: string | null = null) {
    this.emit({ type: 'stream_event', event: { type: 'message_start' }, parent_tool_use_id: parent });
    this.emit({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      parent_tool_use_id: parent,
    });
  }

  done(extra: Record<string, unknown> = {}, uuid = this.taken.at(-1)?.uuid) {
    this.emit({ type: 'result', subtype: 'success', is_error: false, user_message_uuid: uuid, ...extra });
  }

  async hook(event: HookEvent, input: Record<string, unknown>): Promise<HookJSONOutput> {
    const matchers = (this.options.hooks?.[event] ?? []) as HookCallbackMatcher[];
    let output: HookJSONOutput = {};
    for (const matcher of matchers) {
      for (const callback of matcher.hooks) {
        output = await callback(
          { session_id: this.sessionId, transcript_path: '', cwd: '', hook_event_name: event, ...input } as never,
          undefined,
          { signal: new AbortController().signal },
        );
      }
    }
    return output;
  }

  async canUseTool(toolName: string, input: Record<string, unknown>): Promise<PermissionResult | null> {
    const canUseTool = this.options.canUseTool;
    if (!canUseTool) throw new Error('no canUseTool');
    return await canUseTool(toolName, input, { signal: new AbortController().signal, toolUseID: 't1' } as never);
  }

  mcp(): { mcpServers: Record<string, Record<string, unknown>> } {
    return JSON.parse(readFileSync(this.options.extraArgs?.['mcp-config'] as string, 'utf8'));
  }

  settings(): Record<string, unknown> {
    return this.options.settings as Record<string, unknown>;
  }

  env(): Record<string, string | undefined> {
    return this.options.env ?? {};
  }
}

let current: (Setup & { claudes: FakeClaude[]; harness: ClaudeCodeHarness }) | null = null;
afterEach(async () => {
  vi.unstubAllEnvs();
  await current?.cleanup();
  current = null;
});

function start(
  options: {
    actionTimeoutMs?: number;
    extensions?: Extensions;
    model?: string;
    models?: ModelChoice[];
    always?: AlwaysContext;
    setup?: ClaudeSetup;
    readable?: () => readonly string[];
    plugins?: { dirs(): string[] };
    permissions?: ToolPermissions;
    openUrl?: (url: string) => Promise<boolean>;
    traces?: Traces;
    now?: () => number;
    catalog?: unknown[];
    runMode?: PermissionMode;
    commands?: boolean;
    signIn?: { needsSignIn(entry: McpServerEntry): boolean };
  } = {},
) {
  const claudes: FakeClaude[] = [];
  let harness!: ClaudeCodeHarness;
  const base = setup(
    {
      name: 'claude-code',
      get models() {
        return harness.models;
      },
      start: (context) =>
        harness.start({
          ...context,
          ...(options.runMode ? { permissionMode: options.runMode } : {}),
          ...(options.commands ? { commands: new CommandSandbox() } : {}),
        }),
      defaultModelLabel: (w) => harness.defaultModelLabel(w),
      efforts: (model) => harness.efforts(model),
      forget: (conversationId) => harness.forget(conversationId),
    },
    { actionTimeoutMs: options.actionTimeoutMs, ...(options.traces ? { traces: options.traces } : {}) },
  );
  harness = new ClaudeCodeHarness({
    claudeBin: '/app/claude',
    dataDir: base.dir,
    workDir: join(base.dir, 'work'),
    instructions: 'あなたは Jarvis。',
    actionTimeoutMs: options.actionTimeoutMs ?? 5_000,
    ...(options.setup ? { setup: options.setup } : {}),
    ...(options.readable ? { readable: options.readable } : {}),
    home: '/Users/owner',
    ...(options.model ? { model: options.model } : {}),
    ...(options.models ? { models: options.models } : {}),
    always: options.always,
    ...(options.plugins ? { plugins: options.plugins } : {}),
    ...(options.permissions ? { permissions: options.permissions } : {}),
    ...(options.openUrl ? { openUrl: options.openUrl } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.signIn ? { signIn: options.signIn } : {}),
    ...(options.extensions
      ? { extensions: { extensions: () => structuredClone(options.extensions as Extensions) } }
      : {}),
    query: ({ prompt, options: sdkOptions }) => {
      const claude = new FakeClaude(prompt, sdkOptions);
      claude.catalog = options.catalog ?? [];
      claudes.push(claude);
      return claude.query();
    },
  });
  current = { ...base, claudes, harness };
  return current;
}

function send(s: Setup, text: string, key: string) {
  return s.app.request('/conversations/c1/messages', {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ text, key }),
  });
}

async function sent(s: ReturnType<typeof start>, text: string, key: string, index = 0) {
  const response = await send(s, text, key);
  const claude = await waitFor(() => s.claudes[index]);
  await waitFor(() => claude.taken.some((message) => message.message.content === text));
  return { claude, turnId: ((await response.json()) as { turnId: string }).turnId };
}

async function turn(s: ReturnType<typeof start>, text: string, key: string, index = 0) {
  const ends = eventsOf(s.store, 'c1').filter((e) => e.type === 'turn-end').length;
  const { claude, turnId } = await sent(s, text, key, index);
  claude.init();
  claude.say('ok');
  claude.done();
  await waitFor(() => eventsOf(s.store, 'c1').filter((e) => e.type === 'turn-end').length > ends);
  return { claude, turnId };
}

describe('images the owner hands over', () => {
  it('saves them in the work folder, names them after the words, and forgets them when the conversation is cleared', async () => {
    const s = start();
    const response = await s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({
        text: 'これ何？',
        key: 'k1',
        images: [{ type: 'image/png', data: 'iVBORw0KGgo=', thumb: '/9j/4AAQ' }],
      }),
    });
    expect(response.status).toBe(202);
    const claude = await waitFor(() => s.claudes[0]);
    const content = await waitFor(() => claude.taken[0]?.message.content);
    expect(typeof content).toBe('string');
    const folder = join(s.dir, 'work', 'images', 'c1');
    const path = String(content).match(/^- (.+\.png)$/m)?.[1] ?? '';
    expect(String(content).startsWith('これ何？\n\nImages attached (open with Read):\n- ')).toBe(true);
    expect(path.startsWith(folder)).toBe(true);
    expect(readFileSync(path).toString('base64')).toBe('iVBORw0KGgo=');
    expect(statSync(path).mode & 0o777).toBe(0o600);
    claude.init();
    claude.done();
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    await s.conversations.clear('c1');
    expect(existsSync(folder)).toBe(false);
  });

  it('forgets them on a clear after a restart, when no session is open', async () => {
    const s = start();
    const folder = join(s.dir, 'work', 'images', 'c2');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'left.png'), 'x');
    await s.conversations.clear('c2');
    expect(existsSync(folder)).toBe(false);
  });
});

describe('Claude Code through the Agent SDK', () => {
  it('leaves every provider key out of Claude Code’s environment', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'not-a-real-key');
    vi.stubEnv('ANTHROPIC_API_KEY', 'not-a-real-key');
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'not-a-real-token');
    const s = start();
    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.env().OPENROUTER_API_KEY).toBeUndefined();
    expect(claude.env().ANTHROPIC_API_KEY).toBeUndefined();
    expect(claude.env().ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  it('starts Claude Code apart from the owner’s own setup, with the hooks and only the jarvis MCP server', async () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
    vi.stubEnv('CLAUDE_CODE_EXPERIMENTAL_CODE_MODE', '0');
    const s = start();
    const { claude } = await turn(s, 'hi', 'k1');
    const options = claude.options;

    expect(options.pathToClaudeCodeExecutable).toBe('/app/claude');
    expect(options.cwd).toBe(join(s.dir, 'work'));
    expect(options.settingSources).toEqual(['project']);
    expect(options.strictMcpConfig).toBe(true);
    expect(options.permissionMode).toBe('auto');
    expect(options.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(options.resume).toBeUndefined();
    expect(options.systemPrompt).toEqual({
      type: 'preset',
      preset: 'claude_code',
      append: 'あなたは Jarvis。',
      snapshot: true,
    });
    expect(options.includePartialMessages).toBe(true);
    expect(options.plugins).toEqual([]);
    expect(Object.keys(options.hooks ?? {}).sort()).toEqual([
      'PermissionDenied',
      'PostToolUse',
      'PostToolUseFailure',
      'PreToolUse',
      'SessionStart',
      'UserPromptSubmit',
    ]);

    const env = claude.env();
    expect(env.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('1');
    expect(env.CLAUDE_CODE_DISABLE_CLAUDE_MDS).toBe('1');
    expect(env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe('false');
    expect(env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBeUndefined();
    expect(env.PATH).toBe(process.env.PATH);

    expect(claude.settings()).toEqual({
      permissions: {
        allow: ['mcp__jarvis'],
        blockReadsOutsideWorkingDirectories: true,
        blockWritesOutsideWorkingDirectories: true,
      },
      autoCompactWindow: 233_000,
      env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '0', CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1' },
      skipAutoPermissionPrompt: true,
    });

    const path = options.extraArgs?.['mcp-config'] as string;
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const mcp = claude.mcp();
    expect(Object.keys(mcp.mcpServers)).toEqual(['jarvis']);
    expect(mcp.mcpServers.jarvis?.url).toBe(`http://${HOST}/mcp`);
  });

  it('keeps the owner’s own Claude Code folder when their shell names one', async () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/Users/owner/.claude-work');
    const s = start();
    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.env().CLAUDE_CONFIG_DIR).toBe('/Users/owner/.claude-work');
    expect(claude.options.settingSources).toEqual(['project']);
  });

  it('sends the words as they are, streams the answer, and ends the turn on its result', async () => {
    const s = start();
    const { claude, turnId } = await sent(s, '一行目\n二行目', 'k1');
    expect(claude.taken[0]?.message).toEqual({ role: 'user', content: '一行目\n二行目' });
    claude.init();
    claude.say('答えです。');
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'text-delta'));
    await claude.hook('PreToolUse', { tool_name: 'Read', tool_input: {} });
    await claude.hook('PreToolUse', { tool_name: 'mcp__jarvis__frame_add', tool_input: {} });
    claude.say('subagent', 'tool-1');
    await claude.hook('PostToolUse', { tool_name: 'Read', tool_input: {} });
    claude.say('続きです。');
    claude.done();
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    expect(eventsOf(s.store, 'c1').filter((e) => e.type !== 'status')).toEqual([
      { type: 'turn-start', turnId, text: '一行目\n二行目' },
      { type: 'text-delta', turnId, text: '答えです。' },
      { type: 'tool', turnId, phase: 'start', name: 'Read', label: 'ファイルを読む' },
      { type: 'tool', turnId, phase: 'end', name: 'Read', label: 'ファイルを読む' },
      { type: 'text-delta', turnId, text: '\n\n続きです。' },
      { type: 'turn-end', turnId, reason: 'completed' },
    ]);

    await turn(s, 'next', 'k2');
    expect(s.claudes).toHaveLength(1);
  });

  it('says where the text stops before a step', async () => {
    const s = start();
    const { claude, turnId } = await sent(s, '天気は', 'k1');
    claude.init();
    claude.emit({ type: 'stream_event', event: { type: 'message_start' }, parent_tool_use_id: null });
    claude.emit({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      parent_tool_use_id: null,
    });
    claude.emit({
      type: 'stream_event',
      event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Checking the weather' } },
      parent_tool_use_id: null,
    });
    claude.emit({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 }, parent_tool_use_id: null });
    claude.emit({
      type: 'stream_event',
      event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'x', name: 'Read' } },
      parent_tool_use_id: null,
    });
    claude.emit({ type: 'stream_event', event: { type: 'content_block_stop', index: 1 }, parent_tool_use_id: null });
    claude.done();
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    expect(eventsOf(s.store, 'c1').filter((e) => e.type !== 'status')).toEqual([
      { type: 'turn-start', turnId, text: '天気は' },
      { type: 'text-delta', turnId, text: 'Checking the weather' },
      { type: 'text-end', turnId },
      { type: 'turn-end', turnId, reason: 'completed' },
    ]);
  });

  it('traces the turn inside Claude Code while a collector is set, with numbers and names only', async () => {
    const { traces, spans } = collector();
    let clock = 0;
    const s = start({ traces, now: () => clock });
    const { claude, turnId } = await sent(s, '天気は', 'k1');
    const env = claude.env();
    expect(env.CLAUDE_CODE_EMIT_STARTUP_TIMING).toBe('1');
    expect(env.CLAUDE_CODE_ENABLE_TELEMETRY).toBe('1');
    expect(env.CLAUDE_CODE_ENHANCED_TELEMETRY_BETA).toBe('1');
    expect(env.OTEL_TRACES_EXPORTER).toBe('otlp');
    expect(env.OTEL_RESOURCE_ATTRIBUTES).toBe('jarvis.conversation.id=c1');
    claude.init();
    const event = async (e: Record<string, unknown>) => {
      claude.emit({ type: 'stream_event', event: e, parent_tool_use_id: null });
      await new Promise((resolve) => setTimeout(resolve, 5));
    };
    clock = 800;
    await event({
      type: 'message_start',
      message: {
        model: 'claude-opus-5-5',
        usage: { cache_read_input_tokens: 30_000, cache_creation_input_tokens: 500, input_tokens: 20 },
      },
    });
    await event({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } });
    clock = 2_000;
    await event({ type: 'content_block_stop', index: 0 });
    await claude.hook('PreToolUse', {
      tool_name: 'Read',
      tool_input: {},
      tool_use_id: 'u1',
      effort: { level: 'high' },
    });
    clock = 2_600;
    await claude.hook('PostToolUse', { tool_name: 'Read', tool_input: {}, tool_use_id: 'u1', tool_response: {} });
    await event({ type: 'message_start', message: { model: 'claude-opus-5-5', usage: {} } });
    clock = 3_000;
    await event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '晴れです。' } });
    claude.done({ ttft_ms: 780, time_to_request_ms: 120, time_to_request_phases_ms: { input_hooks: 90, other: 5 } });
    const root = await waitFor(() => spans().find((span) => span.name === 'jarvis.turn'));
    expect(root.traceId).toBe(traceIdOf(turnId));
    expect(root.attributes).toMatchObject({
      'jarvis.conversation.id': 'c1',
      'jarvis.harness': 'claude-code',
      'jarvis.turn.end': 'completed',
      'jarvis.model.first_token_ms': 780,
      'jarvis.model.thought_ms': 1200,
      'jarvis.model.requests_before_words': 2,
      'jarvis.steps_before_words': ['Read'],
      'jarvis.slowest_step.name': 'Read',
      'jarvis.slowest_step.ms': 600,
      'gen_ai.usage.cache_read_input_tokens': 30_000,
      'gen_ai.usage.cache_creation_input_tokens': 500,
      'gen_ai.usage.input_tokens': 20,
      'gen_ai.request.model': 'claude-opus-5-5',
      'jarvis.model.effort': 'high',
    });
    expect(root.attributes['session.id']).toBe(claude.sessionId);
    expect(spans().find((span) => span.name === 'claude_code.prepare')?.attributes).toEqual({
      'claude_code.prepare.input_hooks_ms': 90,
    });
    expect(JSON.stringify(spans())).not.toContain('晴れ');
    expect(JSON.stringify(spans())).not.toContain('天気');
  });

  it('measures nothing and asks Claude Code for no telemetry while no collector is set', async () => {
    const s = start();
    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.env().CLAUDE_CODE_EMIT_STARTUP_TIMING).toBeUndefined();
    expect(claude.env().CLAUDE_CODE_ENHANCED_TELEMETRY_BETA).toBeUndefined();
  });

  it('never gives Claude Code the collector, its key or the switches that put what was said in telemetry', () => {
    const before = { ...process.env };
    process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'https://collector.example';
    process.env.OTEL_EXPORTER_OTLP_HEADERS = 'authorization=Bearer%20test-only';
    process.env.OTEL_EXPORTER_OTLP_TRACES_HEADERS = 'x-test=1';
    process.env.OTEL_LOG_USER_PROMPTS = '1';
    process.env.OTEL_LOG_TOOL_DETAILS = '1';
    try {
      const env = claudeEnv(new Set(['OTEL_LOG_USER_PROMPTS', 'OTEL_EXPORTER_OTLP_HEADERS']));
      expect(Object.keys(env).filter((key) => key.startsWith('OTEL_'))).toEqual([]);
    } finally {
      process.env = before;
    }
    expect(
      tracingEnv(
        'c 1',
        { url: 'http://127.0.0.1:8790/mcp', token: 'mcp token' },
        { OTEL_RESOURCE_ATTRIBUTES: 'team=me', OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf' },
      ),
    ).toEqual({
      CLAUDE_CODE_EMIT_STARTUP_TIMING: '1',
      CLAUDE_CODE_ENABLE_TELEMETRY: '1',
      CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: '1',
      OTEL_TRACES_EXPORTER: 'otlp',
      OTEL_METRICS_EXPORTER: 'none',
      OTEL_LOGS_EXPORTER: 'none',
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'http://127.0.0.1:8790/otel/v1/traces',
      OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: 'http/json',
      OTEL_EXPORTER_OTLP_TRACES_HEADERS: 'x-jarvis-token=mcp%20token',
      OTEL_RESOURCE_ATTRIBUTES: 'team=me,jarvis.conversation.id=c%201',
    });
  });

  it("sends Claude Code's own traces on to the collector only with a live session's MCP token", async () => {
    const { traces, sent: exported } = collector();
    const s = start({ traces });
    const { claude } = await sent(s, '天気は', 'k1');
    const env = claude.env();
    const token = decodeURIComponent(env.OTEL_EXPORTER_OTLP_TRACES_HEADERS?.split('=')[1] ?? '');
    const path = new URL(env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ?? '').pathname;
    const body = JSON.stringify({ resourceSpans: [{ scopeSpans: [] }] });
    const post = (headers: Record<string, string>, payload = body) =>
      s.app.request(path, {
        method: 'POST',
        headers: { Host: '127.0.0.1:8790', 'Content-Type': 'application/json', ...headers },
        body: payload,
      });
    expect((await post({})).status).toBe(401);
    expect((await post({ 'x-jarvis-token': 'not-a-session' })).status).toBe(401);
    expect((await post({ 'x-jarvis-token': token }, '{"spans":[]}')).status).toBe(400);
    const before = exported.length;
    expect((await post({ 'x-jarvis-token': token })).status).toBe(200);
    await Promise.resolve();
    expect(exported.length).toBe(before + 1);
    expect(exported.at(-1)).toMatchObject({
      url: 'http://collector.test/v1/traces',
      headers: { Authorization: 'Basic x' },
      body,
    });
  });

  it('starts Claude Code ahead of the words when the panel asks, and the next message goes to it', async () => {
    const s = start();
    const warmed = await s.app.request('/conversations/c1/warm', {
      method: 'POST',
      headers: clientHeaders(),
      body: '{}',
    });
    expect(warmed.status).toBe(202);
    const claude = await waitFor(() => s.claudes[0]);
    expect(claude.taken).toEqual([]);
    await s.app.request('/conversations/c1/warm', { method: 'POST', headers: clientHeaders(), body: '{}' });
    await turn(s, 'hi', 'k1');
    expect(s.claudes).toHaveLength(1);
    expect(eventsOf(s.store, 'c1').some((e) => e.type === 'notice')).toBe(false);
    const timing = (body: unknown) =>
      s.app.request('/conversations/c1/timings', {
        method: 'POST',
        headers: clientHeaders(),
        body: JSON.stringify(body),
      });
    expect((await timing({ turnId: 't1', sent: 10, firstWords: 900 })).status).toBe(204);
    expect((await timing({ turnId: 't1', firstSound: 900 })).status).toBe(400);
    expect((await timing({ turnId: 't1', said: 'hello' })).status).toBe(400);
  });

  it('tells Claude Code with each message the language the owner picked', async () => {
    const s = start();
    s.store.setLanguage('en');
    const { claude } = await turn(s, 'hello', 'k1');
    const told = async () =>
      (await claude.hook('UserPromptSubmit', { prompt: 'x' })) as {
        hookSpecificOutput: { hookEventName: string; additionalContext: string };
      };
    const first = await told();
    expect(first.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    expect(first.hookSpecificOutput.additionalContext).toContain('is English.');
    s.store.setLanguage('ja');
    expect((await told()).hookSpecificOutput.additionalContext).toContain('is Japanese');
  });

  it('asks the owner before a risky step and lets it run on their allow', async () => {
    const s = start();
    const { claude } = await sent(s, 'go', 'k1');
    claude.init();
    const input = { command: 'rm -rf build', description: 'build フォルダを消す' };
    const deciding = claude.canUseTool('Bash', input);
    const action = await answer(s, 1, ALLOW);
    expect(action).toMatchObject({
      kind: 'permission',
      question: 'コマンドを実行します（build フォルダを消す）が、いいですか？',
      options: permissionOptions(ja),
      detail: 'rm -rf build',
    });
    expect(await deciding).toEqual({ behavior: 'allow', updatedInput: input });
  });

  it('answers no when the owner does not answer in time', async () => {
    const s = start({ actionTimeoutMs: 30 });
    const { claude } = await sent(s, 'go', 'k1');
    expect(await claude.canUseTool('Write', {})).toMatchObject({ behavior: 'deny' });
  });

  it('answers a spoken no to a permission question with deny, and the words never reach Claude Code', async () => {
    const s = start();
    const { claude } = await sent(s, 'go', 'k1');
    const deciding = claude.canUseTool('Write', {});
    await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'action'));
    expect(await (await send(s, 'やめて', 'k2')).json()).toMatchObject({ choice: DENY });
    expect(await deciding).toMatchObject({ behavior: 'deny' });
    expect(claude.taken.map((message) => message.message.content)).toEqual(['go']);
  });

  it('keeps a permission card open through talk, and hands the talk to Claude Code at its next pause', async () => {
    const s = start();
    const { claude } = await sent(s, 'go', 'k1');
    let decided = false;
    const deciding = claude.canUseTool('Write', {}).finally(() => {
      decided = true;
    });
    await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'action'));
    expect(await (await send(s, 'それより明日の天気は？', 'k2')).json()).toMatchObject({ added: true });
    await waitFor(() => claude.taken.length > 1);
    expect(claude.taken.at(-1)).toMatchObject({ message: { content: 'それより明日の天気は？' }, priority: 'next' });
    expect(decided).toBe(false);
    expect(eventsOf(s.store, 'c1').some((e) => e.type === 'action-closed')).toBe(false);

    expect(await (await send(s, '許可', 'k3')).json()).toMatchObject({ choice: 'allow' });
    expect(await deciding).toMatchObject({ behavior: 'allow' });
  });

  it('keeps Claude Code’s own question open through talk', async () => {
    const s = start();
    const { claude } = await sent(s, 'go', 'k1');
    const questions = [
      { question: 'Which city?', header: 'City', options: [{ label: '東京', description: '' }], multiSelect: false },
    ];
    let decided = false;
    const output = claude
      .hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions } })
      .finally(() => {
        decided = true;
      });
    await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'action'));
    expect(await (await send(s, '今何時？', 'k2')).json()).toMatchObject({ added: true });
    expect(decided).toBe(false);
    expect(await (await send(s, '東京', 'k3')).json()).toMatchObject({ answered: expect.any(String) });
    expect(await output).toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow' } });
  });

  it('answers Claude Code’s own AskUserQuestion with the picked label', async () => {
    const s = start();
    const questions = [
      {
        question: 'Which city?',
        header: 'City',
        options: [
          { label: '東京', description: '' },
          { label: '大阪', description: '' },
        ],
        multiSelect: false,
      },
    ];
    const { claude } = await sent(s, 'go', 'k1');
    const output = claude.hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions } });
    const action = await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'action'));
    expect(action).toMatchObject({
      kind: 'question',
      question: 'Which city?',
      options: [
        { id: 'option-1', label: '東京' },
        { id: 'option-2', label: '大阪' },
      ],
    });
    expect(await (await send(s, '大阪', 'k2')).json()).toMatchObject({ choice: 'option-2' });
    expect(await output).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput: { questions, answers: { 'Which city?': '大阪' } },
      },
    });
    expect(eventsOf(s.store, 'c1').some((e) => e.type === 'tool')).toBe(false);
  });

  it('ends the turn and tells the owner once when it stops on an API error', async () => {
    const s = start();
    const { claude, turnId } = await sent(s, 'go', 'k1');
    claude.init();
    claude.emit({ type: 'assistant', error: 'rate_limit', parent_tool_use_id: null, message: { content: [] } });
    claude.done({ subtype: 'error_during_execution', is_error: true });
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    const events = eventsOf(s.store, 'c1');
    expect(events.filter((e) => e.type === 'notice')).toEqual([
      expect.objectContaining({ type: 'notice', kind: 'limit' }),
    ]);
    expect(events.filter((e) => e.type !== 'status').at(-1)).toEqual({ type: 'turn-end', turnId, reason: 'failed' });
  });

  it('says a failed turn failed when Claude Code gives no reason', async () => {
    const s = start();
    const { claude } = await sent(s, 'go', 'k1');
    claude.init();
    claude.done({ subtype: 'error_max_turns', is_error: true });
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    expect(eventsOf(s.store, 'c1')).toContainEqual({ type: 'notice', kind: 'failed', message: ja.notice.claudeError });
  });

  it('tells the owner when auto mode blocked a step, and ends a failed tool', async () => {
    const s = start();
    const { claude, turnId } = await sent(s, 'go', 'k1');
    await claude.hook('PreToolUse', { tool_name: 'Bash', tool_input: {} });
    await claude.hook('PostToolUseFailure', { tool_name: 'Bash', tool_input: {}, error: 'Exit code 1' });
    await claude.hook('PermissionDenied', {
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf /tmp/build', description: 'build を消す' },
      reason: '[Irreversible Local Destruction]',
    });
    const events = eventsOf(s.store, 'c1');
    expect(events).toContainEqual({ type: 'tool', turnId, phase: 'end', name: 'Bash', label: 'コマンドを実行' });
    expect(events).toContainEqual({
      type: 'notice',
      kind: 'blocked',
      message: '「コマンドを実行します（build を消す）」は自動モードの安全確認で止められました。',
    });
  });

  it('stops the turn by interrupting Claude Code, which keeps running for the next message', async () => {
    const s = start();
    const { claude, turnId } = await sent(s, 'long', 'k1');
    claude.init();
    const stopped = claude.taken[0]?.uuid;
    await s.app.request('/conversations/c1/abort', { method: 'POST', headers: clientHeaders() });
    expect(claude.interrupted).toBe(1);
    expect(eventsOf(s.store, 'c1')).toContainEqual({ type: 'turn-end', turnId, reason: 'aborted' });

    const { turnId: next } = await sent(s, 'again', 'k2');
    claude.say('late');
    claude.done({}, stopped);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(eventsOf(s.store, 'c1').filter((e) => e.type === 'turn-end')).toHaveLength(1);
    claude.say('ok');
    claude.done();
    await waitFor(() => eventsOf(s.store, 'c1').filter((e) => e.type === 'turn-end').length === 2);
    const texts = eventsOf(s.store, 'c1').filter((e) => e.type === 'text-delta');
    expect(texts.every((e) => e.type === 'text-delta' && e.turnId === next)).toBe(true);
    expect(s.claudes).toHaveLength(1);
  });

  it('gives words said while it works to Claude Code at priority next, and ends the turn once', async () => {
    const s = start();
    const { claude, turnId } = await sent(s, 'fix the tests', 'k1');
    claude.init();
    claude.say('Running them.');
    const res = await send(s, 'also the README', 'k2');
    expect(await res.json()).toMatchObject({ turnId, added: true });
    await waitFor(() => claude.taken.length === 2);
    expect(claude.taken[1]).toMatchObject({
      type: 'user',
      message: { role: 'user', content: 'also the README' },
      priority: 'next',
    });
    expect(claude.interrupted).toBe(0);
    claude.say('And the README.');
    claude.done({ user_message_uuid: claude.taken[0]?.uuid, user_message_uuids: claude.taken.map((m) => m.uuid) });
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    const events = eventsOf(s.store, 'c1');
    expect(events.filter((e) => e.type === 'turn-end')).toEqual([{ type: 'turn-end', turnId, reason: 'completed' }]);
    expect(events.filter((e) => e.type === 'turn-add')).toEqual([
      { type: 'turn-add', turnId, text: 'also the README' },
    ]);
    expect(events.filter((e) => e.type === 'text-delta').every((e) => e.turnId === turnId)).toBe(true);
  });

  it('answers words the turn ended before taking in still in that turn, then ends it', async () => {
    const s = start();
    const { claude, turnId } = await sent(s, 'long', 'k1');
    claude.init();
    await send(s, 'and then?', 'k2');
    await waitFor(() => claude.taken.length === 2);
    const [first, added] = claude.taken;
    claude.say('Done.');
    claude.done({}, first?.uuid);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end')).toBe(false);
    claude.say('Then nothing.');
    claude.done({}, added?.uuid);
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    const texts = eventsOf(s.store, 'c1').filter((e) => e.type === 'text-delta');
    expect(texts.map((e) => e.type === 'text-delta' && [e.turnId, e.text])).toEqual([
      [turnId, 'Done.'],
      [turnId, '\n\nThen nothing.'],
    ]);
  });

  it('ends the turn on a result that names no words, with words given to it', async () => {
    const s = start();
    const { claude, turnId } = await sent(s, 'long', 'k1');
    claude.init();
    await send(s, 'and then?', 'k2');
    await waitFor(() => claude.taken.length === 2);
    claude.say('Done.');
    claude.emit({ type: 'result', subtype: 'success', is_error: false });
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    expect(eventsOf(s.store, 'c1').filter((e) => e.type === 'turn-end')).toEqual([
      { type: 'turn-end', turnId, reason: 'completed' },
    ]);
  });

  it('drops words said during a stopped turn that Claude Code had not taken in yet', async () => {
    const s = start();
    const { claude, turnId } = await sent(s, 'long', 'k1');
    claude.init();
    await send(s, 'and this', 'k2');
    await waitFor(() => claude.taken.length === 2);
    claude.receipt = { still_queued: [claude.taken[1]?.uuid as string] };
    await s.app.request('/conversations/c1/abort', { method: 'POST', headers: clientHeaders() });
    expect(eventsOf(s.store, 'c1')).toContainEqual({ type: 'turn-end', turnId, reason: 'aborted' });
    expect(claude.closed).toBe(true);
    const { claude: again } = await turn(s, 'next', 'k3', 1);
    expect(again.options.resume).toBe(claude.sessionId);
  });

  it('starts no Claude Code when stopped while the setup is still read', async () => {
    let checked = () => {};
    const setup = {
      auth: () => 'subscription',
      permissionMode: () => 'auto',
      check: () => new Promise<void>((resolve) => (checked = resolve)),
    } as ClaudeSetup;
    const s = start({ setup });
    const sending = send(s, 'hi', 'k1');
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-start'));
    await s.app.request('/conversations/c1/abort', { method: 'POST', headers: clientHeaders() });
    checked();
    await sending;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(s.claudes).toHaveLength(0);
    expect(eventsOf(s.store, 'c1').at(-1)).toMatchObject({ type: 'turn-end', reason: 'aborted' });
  });

  it('tells the owner when Claude Code stops mid-turn, and resumes the session on the next message', async () => {
    const s = start();
    const { claude } = await sent(s, 'a', 'k1');
    claude.init();
    claude.end(new Error('exited with code 1'));
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    const events = eventsOf(s.store, 'c1');
    expect(events).toContainEqual({ type: 'notice', kind: 'stopped', message: ja.notice.stopped });
    expect(events.at(-1)).toMatchObject({ type: 'turn-end', reason: 'failed' });

    const { claude: again } = await turn(s, 'b', 'k2', 1);
    expect(again.options.resume).toBe(claude.sessionId);
    expect(again.options.sessionId).toBeUndefined();
  });

  it('starts fresh when the resumed history is gone, and the waiting message still goes through', async () => {
    const s = start();
    s.store.ensureConversation('c1', 'claude-code');
    s.store.setHarnessSession('c1', 'claude-code', 'gone-session');
    const { claude: old } = await sent(s, 'hi', 'k1');
    expect(old.options.resume).toBe('gone-session');
    old.end(new Error('No conversation found with session ID: gone-session'));
    const fresh = await waitFor(() => s.claudes[1]);
    expect(fresh.options.resume).toBeUndefined();
    await waitFor(() => fresh.taken[0]?.message.content === 'hi');
    fresh.init();
    fresh.say('ok');
    fresh.done();
    await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'turn-end'));
    const events = eventsOf(s.store, 'c1');
    expect(events).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'ok' }));
    expect(events.filter((e) => e.type !== 'status').at(-1)).toMatchObject({ type: 'turn-end', reason: 'completed' });
    expect(events.some((e) => e.type === 'notice')).toBe(false);
    expect(s.store.conversation('c1')?.harnessSession).toBe(fresh.options.sessionId);
  });
});

describe('what the owner adds', () => {
  it('gives Claude Code the added servers, plugins and skills, and restarts it on the same session when they change', async () => {
    vi.stubEnv('NOTION_API_KEY', 'not-a-real-key');
    vi.stubEnv('OTHER_API_KEY', 'not-a-real-key');
    const extensions: Extensions = { mcpServers: [], plugins: [], skills: [] };
    const s = start({ extensions });
    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.env().NOTION_API_KEY).toBeUndefined();

    extensions.mcpServers.push({
      name: 'notion',
      type: 'http',
      url: 'https://mcp.notion.com/mcp',
      headers: { Authorization: `Bearer ${variable('NOTION_API_KEY')}` },
      allowed: ['search'],
    });
    extensions.mcpServers.push({ name: 'files', type: 'http', url: 'https://files.example/mcp', allowed: ['*'] });
    extensions.mcpServers.push({
      name: 'team',
      type: 'http',
      url: 'https://team.example/mcp',
      secretHeaders: ['Authorization'],
      secretsAt: 1,
    });
    extensions.mcpServers.push({
      name: 'kept',
      type: 'http',
      url: 'https://kept.example/mcp',
      headers: { Authorization: `Bearer ${variable('KEPT_API_KEY')}`, 'X-Team': 'team-42' },
    });
    extensions.mcpServers.push({
      name: 'local',
      type: 'stdio',
      command: 'npx',
      args: ['local-mcp', `--key=${variable('KEPT_API_KEY')}`],
      env: ['KEPT_API_KEY', 'OTHER_VAR'],
    });
    extensions.variables = [{ name: 'KEPT_API_KEY', setAt: 1 }];
    vi.stubEnv('KEPT_API_KEY', 'not-a-real-key');
    extensions.plugins.push('/plugins/mine');
    extensions.skills.push({ name: 'weekly-report', description: '週報', body: '本文' });
    const { claude: again } = await turn(s, 'next', 'k2', 1);

    expect(claude.closed).toBe(true);
    expect(again.options.resume).toBe(claude.sessionId);
    expect(again.options.plugins).toEqual([{ type: 'local', path: '/plugins/mine' }]);
    expect(again.options.strictMcpConfig).toBe(true);
    const mcp = again.mcp();
    expect(Object.keys(mcp.mcpServers).sort()).toEqual(['files', 'jarvis', 'kept', 'local', 'notion', 'team']);
    const kept = mcp.mcpServers.kept as { headers: unknown; headersHelper: string };
    expect(kept.headers).toEqual({ 'X-Team': 'team-42' });
    expect(kept.headersHelper).toMatch(/^'.+\/mcp-run\/kept\.sh'$/);
    expect(readFileSync(kept.headersHelper.slice(1, -1), 'utf8')).toContain('-s jarvish.env -a KEPT_API_KEY -w');
    const local = mcp.mcpServers.local as { command: string; args: unknown; env: unknown };
    expect(local.args).toEqual([]);
    expect(local.env).toEqual({ OTHER_VAR: variable('OTHER_VAR') });
    expect(readFileSync(local.command, 'utf8')).toContain(
      `exec 'npx' 'local-mcp' '--key='"${variable('KEPT_API_KEY')}"`,
    );
    expect(again.env().KEPT_API_KEY).toBeUndefined();
    expect(mcp.mcpServers.team).toEqual({
      type: 'http',
      url: 'https://team.example/mcp',
      headers: {},
      headersHelper: '/usr/bin/security find-generic-password -s jarvish.mcp-headers -a team -w',
    });
    expect(mcp.mcpServers.notion?.headersHelper).toBeUndefined();
    expect(mcp.mcpServers.notion?.allowed).toBeUndefined();
    expect(mcp.mcpServers.notion?.headers).toEqual({ Authorization: `Bearer ${variable('NOTION_API_KEY')}` });
    expect((again.settings().permissions as { allow: string[] }).allow).toEqual(['mcp__jarvis']);
    const call = (tool: string) => again.hook('PreToolUse', { tool_name: tool, tool_input: {} });
    expect(await call('mcp__notion__create_page')).toMatchObject({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' },
    });
    expect(await call('mcp__plugin_mine_server__tool')).toMatchObject({
      hookSpecificOutput: { permissionDecision: 'ask' },
    });
    const allowed = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } };
    expect(await call('mcp__notion__search')).toMatchObject(allowed);
    expect(await call('mcp__files__read')).toMatchObject(allowed);
    expect(await call('mcp__jarvis__frame_add')).toEqual({});
    expect(await call('Bash')).toEqual({});
    expect(again.env().NOTION_API_KEY).toBe('not-a-real-key');
    expect(again.env().OTHER_API_KEY).toBeUndefined();
    expect(readFileSync(join(skillsFolder(join(s.dir, 'work')), 'weekly-report', 'SKILL.md'), 'utf8')).toContain(
      '本文',
    );
    await turn(s, 'more', 'k3', 1);
    expect(s.claudes).toHaveLength(2);
  });

  it('gives Claude Code a server signed in to through Jarvis, leaves out one waiting for a sign-in, and restarts on sign-in', async () => {
    const extensions: Extensions = {
      mcpServers: [
        { name: 'linear', type: 'http', url: 'https://mcp.linear.example/mcp', headers: { 'X-Team': 'one' } },
        { name: 'sentry', type: 'sse', url: 'https://mcp.sentry.example/sse' },
        { name: 'files', type: 'http', url: 'https://files.example/mcp' },
      ],
      plugins: [],
      skills: [],
    };
    const s = start({ extensions, signIn: { needsSignIn: (entry) => entry.name !== 'files' && !entry.signedInAt } });
    const { claude } = await turn(s, 'hi', 'k1');
    expect(Object.keys(claude.mcp().mcpServers).sort()).toEqual(['files', 'jarvis']);
    expect(claude.options.disallowedTools).toEqual([
      'Bash',
      'Monitor',
      'PowerShell',
      'mcp__linear__authenticate',
      'mcp__linear__complete_authentication',
      'mcp__sentry__authenticate',
      'mcp__sentry__complete_authentication',
      'mcp__files__authenticate',
      'mcp__files__complete_authentication',
    ]);

    const linear = extensions.mcpServers[0] as McpServerEntry;
    linear.signedInAt = 1;
    const { claude: again } = await turn(s, 'next', 'k2', 1);
    expect(claude.closed).toBe(true);
    const mcp = again.mcp();
    expect(Object.keys(mcp.mcpServers).sort()).toEqual(['files', 'jarvis', 'linear']);
    const server = mcp.mcpServers.linear as { url: string; headers: unknown; headersHelper: string };
    expect(server.url).toBe('https://mcp.linear.example/mcp');
    expect(server.headers).toEqual({ 'X-Team': 'one' });
    expect(server.headersHelper).toMatch(/^'.+\/mcp-run\/linear\.sign-in\.sh'$/);
    const script = readFileSync(server.headersHelper.slice(1, -1), 'utf8');
    const token = (mcp.mcpServers.jarvis as { headers: { Authorization: string } }).headers.Authorization;
    expect(script).toContain("'http://127.0.0.1:8790/mcp-oauth/linear/headers'");
    expect(script).not.toContain(token.slice('Bearer '.length));
    const tokenFile = join(dirname(server.headersHelper.slice(1, -1)), 'jarvis-token');
    expect(readFileSync(tokenFile, 'utf8')).toBe(`Authorization: ${token}\n`);
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
    expect((mcp.mcpServers.files as { headersHelper?: string }).headersHelper).toBeUndefined();
  });

  it('leaves out a server once it turns out to ask for a sign-in after Claude Code started', async () => {
    const extensions: Extensions = {
      mcpServers: [{ name: 'linear', type: 'http', url: 'https://mcp.linear.example/mcp' }],
      plugins: [],
      skills: [],
    };
    const needed = new Set<string>();
    const s = start({ extensions, signIn: { needsSignIn: (entry) => needed.has(entry.name) } });
    const { claude } = await turn(s, 'hi', 'k1');
    expect(Object.keys(claude.mcp().mcpServers).sort()).toEqual(['jarvis', 'linear']);
    needed.add('linear');
    const { claude: again } = await turn(s, 'next', 'k2', 1);
    expect(claude.closed).toBe(true);
    expect(Object.keys(again.mcp().mcpServers)).toEqual(['jarvis']);
  });

  it('loads the plugins picked in setup, with their MCP servers, and restarts when the picks change', async () => {
    let dirs: string[] = [];
    const s = start({ plugins: { dirs: () => dirs } });
    const plugin = join(s.dir, 'picked', 'memory');
    mkdirSync(join(plugin, '.claude-plugin'), { recursive: true });
    writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'memory' }));
    writeFileSync(
      join(plugin, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          memory: {
            command: 'node',
            args: [`${variable('CLAUDE_PLUGIN_ROOT')}/s.mjs`],
            env: { KEY: variable('NOTION_API_KEY') },
          },
        },
      }),
    );
    vi.stubEnv('NOTION_API_KEY', 'not-a-real-key');

    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.options.plugins).toEqual([]);

    dirs = [plugin];
    const { claude: again } = await turn(s, 'next', 'k2', 1);
    expect(claude.closed).toBe(true);
    expect(again.options.plugins).toEqual([{ type: 'local', path: plugin }]);
    // oxlint-disable-next-line jarvish/no-comments
    // A strict MCP config leaves out a plugin's own servers, so they are written where Claude Code reads them.
    const mcp = again.mcp();
    expect(mcp.mcpServers.plugin_memory_memory).toMatchObject({ command: 'node', args: [join(plugin, 's.mjs')] });
    expect(mcp.mcpServers.jarvis).toBeDefined();
    expect(again.env().NOTION_API_KEY).toBeUndefined();
  });
});

describe('what the panel shows', () => {
  it('says what each step does, leaving out the tools that draw on the panel', async () => {
    const s = start();
    const { claude, turnId } = await sent(s, 'go', 'k1');
    await claude.hook('PreToolUse', { tool_name: 'WebSearch', tool_input: { query: '東京 天気' } });
    await claude.hook('PreToolUse', { tool_name: 'mcp__jarvis__frame_add', tool_input: {} });
    await claude.hook('PreToolUse', {
      tool_name: 'mcp__jarvis__browser_open',
      tool_input: { url: 'https://example.com/a?b=c' },
    });
    expect(eventsOf(s.store, 'c1').filter((e) => e.type === 'tool')).toEqual([
      { type: 'tool', turnId, phase: 'start', name: 'WebSearch', label: '「東京 天気」を検索' },
      { type: 'tool', turnId, phase: 'start', name: 'mcp__jarvis__browser_open', label: 'example.com を開く' },
    ]);
  });

  it('compacts with /compact in the same Claude Code once the reply that asked ends, and goes on there', async () => {
    const s = start();
    const { claude } = await sent(s, 'compress the conversation', 'k1');
    claude.init();
    expect(await s.conversations.compactAfterTurn('c1')).toBe('after-reply');
    claude.say('Compacting once I finish.');
    claude.done();
    const compact = await waitFor(() => claude.taken.find((message) => message.message.content === '/compact'));
    claude.usage = { totalTokens: 6_000, maxTokens: 200_000, percentage: 3, model: 'claude-opus-5-5' };
    claude.emit({ type: 'system', subtype: 'status', status: 'compacting' });
    claude.emit({
      type: 'system',
      subtype: 'compact_boundary',
      compact_metadata: { trigger: 'manual', pre_tokens: 84_000 },
    });
    claude.done({}, compact.uuid);
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'status' && e.context?.used === 6_000));
    await turn(s, 'again', 'k2');
    expect(s.claudes).toHaveLength(1);
    expect(claude.taken.map((message) => message.message.content)).toEqual([
      'compress the conversation',
      '/compact',
      'again',
    ]);
    expect(eventsOf(s.store, 'c1').filter((e) => e.type === 'notice')).toEqual([]);
  });

  it('hands words said while compacting after /compact, and tells the user when no compaction came of it', async () => {
    const s = start();
    const { claude } = await sent(s, 'compress it', 'k1');
    claude.init();
    await s.conversations.compactAfterTurn('c1');
    claude.done();
    const compact = await waitFor(() => claude.taken.find((message) => message.message.content === '/compact'));
    const { turnId } = await sent(s, 'next', 'k2');
    claude.done({}, compact.uuid);
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'notice'));
    expect(eventsOf(s.store, 'c1').filter((e) => e.type === 'notice')).toEqual([
      { type: 'notice', kind: 'failed', message: ja.notice.couldNotCompact },
    ]);
    expect(eventsOf(s.store, 'c1').filter((e) => e.type === 'turn-end')).toHaveLength(1);
    claude.say('ok');
    claude.done();
    await waitFor(() => eventsOf(s.store, 'c1').at(-1)?.type === 'turn-end');
    expect(eventsOf(s.store, 'c1').at(-1)).toEqual({ type: 'turn-end', turnId, reason: 'completed' });
  });

  it('passes the model on when Claude Code starts, and the context after each answer, only when they change', async () => {
    const s = start();
    const { claude } = await sent(s, 'hi', 'k1');
    claude.usage = { totalTokens: 84_000, maxTokens: 200_000, percentage: 42, model: 'claude-opus-5-5' };
    claude.init('ignored', 'claude-opus-5-5');
    claude.done();
    await waitFor(() => eventsOf(s.store, 'c1').filter((e) => e.type === 'status').length === 2);
    claude.usage = { totalTokens: 84_000, maxTokens: 200_000, percentage: 42, model: 'claude-opus-5-5' };
    await sent(s, 'more', 'k2');
    claude.done();
    await waitFor(() => eventsOf(s.store, 'c1').filter((e) => e.type === 'turn-end').length === 2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(eventsOf(s.store, 'c1').filter((e) => e.type === 'status')).toEqual([
      { type: 'status', model: { id: 'claude-opus-5-5', name: 'Opus 5.5' }, context: null },
      {
        type: 'status',
        model: { id: 'claude-opus-5-5', name: 'Opus 5.5' },
        context: { used: 84_000, size: 200_000, percent: 42 },
      },
    ]);
  });

  it('says what fills the context, row by row, for the context window', async () => {
    const s = start();
    const before = await s.app.request('/conversations/c1/context', { headers: clientHeaders() });
    expect(await before.json()).toEqual({ detail: null });
    const { claude } = await sent(s, 'hi', 'k1');
    claude.usage = {
      totalTokens: 30_000,
      maxTokens: 200_000,
      percentage: 15,
      model: 'claude-opus-5-5',
      categories: [
        { id: 'system_prompt', name: 'System prompt', tokens: 3_000, kind: 'used', color: 'x' },
        { id: 'messages', name: 'Messages', tokens: 20_000, kind: 'used', color: 'x' },
        { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 9_000, kind: 'deferred', color: 'x' },
        { id: 'free_space', name: 'Free space', tokens: 170_000, kind: 'free', color: 'x' },
        { id: 'skills', name: 'Skills', tokens: 0, kind: 'used', color: 'x' },
      ],
      mcpTools: [
        { name: 'frame_change', serverName: 'jarvis', tokens: 800 },
        { name: 'frame_add', serverName: 'jarvis', tokens: 1_200 },
        { name: 'later', serverName: 'other', tokens: 500, isLoaded: false },
      ],
      memoryFiles: [{ path: '/work/MEMORY.md', type: 'Project', tokens: 400 }],
      skills: {
        totalSkills: 1,
        includedSkills: 1,
        tokens: 90,
        skillFrontmatter: [{ name: 'ui-sdk', source: 'project', tokens: 90 }],
      },
      agents: [],
    };
    const res = await s.app.request('/conversations/c1/context', { headers: clientHeaders() });
    expect(await res.json()).toEqual({
      detail: {
        used: 30_000,
        size: 200_000,
        percent: 15,
        model: 'claude-opus-5-5',
        parts: [
          { id: 'free_space', name: 'Free space', tokens: 170_000, kind: 'free' },
          { id: 'messages', name: 'Messages', tokens: 20_000, kind: 'used' },
          { id: 'system_prompt', name: 'System prompt', tokens: 3_000, kind: 'used' },
        ],
        items: [
          { group: 'mcp', name: 'jarvis', tokens: 2_000 },
          { group: 'memory', name: 'MEMORY.md', tokens: 400 },
          { group: 'skill', name: 'ui-sdk', tokens: 90 },
        ],
      },
    });
    claude.done();
  });

  it('starts with the model the owner picked, and switches the running Claude Code to a new pick', async () => {
    const models = [
      { id: 'claude-opus-5-5', label: 'Opus 5.5' },
      { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
    ];
    const s = start({ models });
    const pick = (model: string | null) =>
      s.app.request('/conversations/c1/model', {
        method: 'POST',
        headers: clientHeaders(),
        body: JSON.stringify({ model }),
      });
    expect((await pick('claude-unknown-1')).status).toBe(404);
    expect((await pick('claude-opus-5-5')).status).toBe(204);
    const listNow = async () =>
      (await (await s.app.request('/conversations/c1/models', { headers: clientHeaders() })).json()) as object;
    expect(await listNow()).toEqual({
      choices: models,
      defaultLabel: 'Claude Code の既定',
      selected: 'claude-opus-5-5',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      effort: null,
      pending: false,
    });

    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.options.model).toBe('claude-opus-5-5');
    expect(await listNow()).toMatchObject({ selected: 'claude-opus-5-5', pending: false });

    expect((await pick('claude-haiku-5-5')).status).toBe(204);
    await waitFor(() => claude.models.length === 1);
    expect(claude.models).toEqual(['claude-haiku-5-5']);
    expect(await listNow()).toMatchObject({ selected: 'claude-haiku-5-5', pending: false });

    expect((await pick(null)).status).toBe(204);
    await waitFor(() => claude.models.length === 2);
    expect(claude.models[1]).toBeUndefined();
    await turn(s, 'more', 'k2');
    expect(s.claudes).toHaveLength(1);
  });

  it('talks with the default model until the owner picks another, and goes back to it when the pick is cleared', async () => {
    const models = [
      { id: 'claude-opus-5-5', label: 'Opus 5.5' },
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
    ];
    const s = start({ model: 'claude-sonnet-5-5', models });
    const pick = (model: string | null) =>
      s.app.request('/conversations/c1/model', {
        method: 'POST',
        headers: clientHeaders(),
        body: JSON.stringify({ model }),
      });
    const listNow = async () =>
      (await (await s.app.request('/conversations/c1/models', { headers: clientHeaders() })).json()) as object;
    expect(await listNow()).toMatchObject({ defaultLabel: '既定（Sonnet 5.5）', selected: null });

    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.options.model).toBe('claude-sonnet-5-5');

    expect((await pick('claude-opus-5-5')).status).toBe(204);
    await waitFor(() => claude.models.length === 1);
    expect(claude.models).toEqual(['claude-opus-5-5']);

    expect((await pick(null)).status).toBe(204);
    await waitFor(() => claude.models.length === 2);
    expect(claude.models[1]).toBe('claude-sonnet-5-5');
  });

  it('starts again on the same session with the new pick when the switch did not take', async () => {
    const models = [{ id: 'claude-haiku-5-5', label: 'Haiku 5.5' }];
    const s = start({ models });
    const { claude } = await turn(s, 'hi', 'k1');
    claude.failSetModel = true;
    await s.app.request('/conversations/c1/model', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ model: 'claude-haiku-5-5' }),
    });
    const listNow = async () =>
      (await (await s.app.request('/conversations/c1/models', { headers: clientHeaders() })).json()) as object;
    expect(await listNow()).toMatchObject({ selected: 'claude-haiku-5-5', pending: true });
    const { claude: again } = await turn(s, 'next', 'k2', 1);
    expect(claude.closed).toBe(true);
    expect(again.options.model).toBe('claude-haiku-5-5');
    expect(again.options.resume).toBe(claude.sessionId);
    expect(await listNow()).toMatchObject({ pending: false });
  });
});

describe('the effort the owner picks', () => {
  const effortOf = (s: ReturnType<typeof start>, effort: string | null) =>
    s.app.request('/conversations/c1/effort', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ effort }),
    });
  const listNow = async (s: ReturnType<typeof start>) =>
    (await (await s.app.request('/conversations/c1/models', { headers: clientHeaders() })).json()) as {
      efforts: string[];
      effort: string | null;
      pending: boolean;
    };

  it('starts with the picked effort and changes it in the running Claude Code', async () => {
    const s = start();
    expect((await effortOf(s, 'huge')).status).toBe(400);
    expect((await effortOf(s, 'xhigh')).status).toBe(204);
    expect(await listNow(s)).toMatchObject({ effort: 'xhigh', pending: false });

    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.options.effort).toBe('xhigh');

    expect((await effortOf(s, 'low')).status).toBe(204);
    await waitFor(() => claude.efforts.length === 1);
    expect(claude.efforts).toEqual(['low']);
    expect(await listNow(s)).toMatchObject({ effort: 'low', pending: false });

    expect((await effortOf(s, null)).status).toBe(204);
    await waitFor(() => claude.efforts.length === 2);
    expect(claude.efforts[1]).toBeNull();
    await turn(s, 'more', 'k2');
    expect(s.claudes).toHaveLength(1);
  });

  it('starts again on the same session with the new effort when the change did not take', async () => {
    const s = start();
    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.options.effort).toBeUndefined();
    claude.failEffort = true;
    expect((await effortOf(s, 'max')).status).toBe(204);
    expect((await listNow(s)).pending).toBe(true);
    const { claude: again } = await turn(s, 'next', 'k2', 1);
    expect(claude.closed).toBe(true);
    expect(again.options.effort).toBe('max');
    expect(again.options.resume).toBe(claude.sessionId);
    expect(await listNow(s)).toMatchObject({ pending: false });
  });

  it('offers only the levels the model takes once Claude Code has said which', async () => {
    const models = [
      { id: 'claude-opus-5-5', label: 'Opus 5.5' },
      { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
    ];
    const s = start({
      models,
      model: 'claude-opus-5-5',
      catalog: [
        {
          value: 'claude-opus-5-5',
          displayName: 'Opus',
          description: '',
          supportedEffortLevels: ['low', 'high', 'max'],
        },
        { value: 'claude-haiku-5-5', displayName: 'Haiku', description: '', supportsEffort: false },
      ],
    });
    expect((await listNow(s)).efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect((await effortOf(s, 'medium')).status).toBe(204);
    await turn(s, 'hi', 'k1');
    for (let tries = 0; (await listNow(s)).efforts.length !== 3 && tries < 100; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(await listNow(s)).toMatchObject({ efforts: ['low', 'high', 'max'], effort: null });
    expect((await effortOf(s, 'medium')).status).toBe(404);

    await s.app.request('/conversations/c1/model', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ model: 'claude-haiku-5-5' }),
    });
    expect(await listNow(s)).toMatchObject({ efforts: [], effort: null });
    expect((await effortOf(s, 'high')).status).toBe(404);
  });
});

describe('what Jarvis always loads', () => {
  it('puts SOUL.md in the system prompt and the list in SessionStart, warns about what it could not read, and restarts when they change', async () => {
    let soul = '人となり: 率直に話す';
    let list = 'v1';
    let loaded: AlwaysLoaded = {
      text: '<always source="USER.md（memory）">猫はモチ</always>',
      failed: [{ item: { server: 'notes', uri: 'notes:///USER.md' }, why: { kind: 'no-server', server: 'notes' } }],
    };
    const always: AlwaysContext = {
      soul: () => soul,
      fingerprint: () => soul + list,
      load: async () => loaded,
    };
    const s = start({ always });
    const { claude } = await sent(s, 'hi', 'k1');
    expect(await claude.hook('SessionStart', { source: 'startup' })).toEqual({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: loaded.text },
    });
    expect(claude.options.systemPrompt).toMatchObject({ append: 'あなたは Jarvis。\n\n人となり: 率直に話す' });
    expect(eventsOf(s.store, 'c1')).toContainEqual(
      expect.objectContaining({
        type: 'notice',
        kind: 'warning',
        message: expect.stringContaining('notes:///USER.md（notes）（MCP サーバー notes は追加されていません）'),
      }),
    );
    claude.init();
    claude.done();
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    await claude.hook('SessionStart', { source: 'compact' });
    expect(eventsOf(s.store, 'c1').filter((e) => e.type === 'notice' && e.kind === 'warning')).toHaveLength(1);

    await turn(s, 'more', 'k2');
    expect(s.claudes).toHaveLength(1);

    list = 'v2';
    soul = '人となり: 静かに話す';
    loaded = { text: '', failed: [] };
    const { claude: again } = await sent(s, 'again', 'k3', 1);
    expect(await again.hook('SessionStart', { source: 'resume' })).toEqual({});
    expect(claude.closed).toBe(true);
    expect(again.options.resume).toBe(claude.sessionId);
    expect(again.options.systemPrompt).toMatchObject({ append: 'あなたは Jarvis。\n\n人となり: 率直に話す' });
    again.init();
    again.done();
    await waitFor(() => eventsOf(s.store, 'c1').filter((e) => e.type === 'turn-end').length === 3);
    await s.conversations.clear('c1');
    const { claude: fresh } = await sent(s, 'new', 'k4', 2);
    expect(fresh.options.resume).toBeUndefined();
    expect(fresh.options.systemPrompt).toMatchObject({ append: 'あなたは Jarvis。\n\n人となり: 静かに話す' });
  });
});

describe('the setup the owner chose', () => {
  function chosen(
    change: Partial<{
      auth: 'subscription' | 'api-key';
      permissionMode: PermissionMode;
      hosts: string[];
    }>,
  ) {
    const now = {
      auth: 'subscription' as 'subscription' | 'api-key',
      permissionMode: 'auto' as PermissionMode,
      hosts: [] as string[],
      ...change,
    };
    return {
      now,
      setup: {
        auth: () => now.auth,
        permissionMode: () => now.permissionMode,
        networkHosts: () => now.hosts,
      } as ClaudeSetup,
    };
  }

  it('gives the conversation no tool that runs commands, and leaves them to work sessions', async () => {
    const conversation = await turn(start(), 'hi', 'k1');
    expect(conversation.claude.options.disallowedTools).toEqual(['Bash', 'Monitor', 'PowerShell']);
    expect(conversation.claude.options.sandbox).toBeUndefined();
    await current?.cleanup();
    const work = await turn(start({ commands: true }), 'hi', 'k1');
    expect(work.claude.options.disallowedTools).toBeUndefined();
    expect(work.claude.options.sandbox?.enabled).toBe(true);
  });

  it('runs every command in a sandbox that reads and writes only the work folder and reaches no network', async () => {
    vi.stubEnv('GITHUB_TOKEN', 'not-a-real-token');
    const s = start({ setup: chosen({}).setup, commands: true });
    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.options.sandbox).toEqual({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: true,
      network: { strictAllowlist: true, allowedDomains: [] },
      filesystem: {
        denyRead: ['/Users/owner', s.dir],
        allowRead: [
          join(s.dir, 'work'),
          '/Users/owner/.gitconfig',
          '/Users/owner/.config/git/config',
          '/Users/owner/.config/git/ignore',
          '/Users/owner/.config/git/attributes',
        ],
      },
      credentials: { envVars: expect.arrayContaining([{ name: 'GITHUB_TOKEN', mode: 'deny' }]) },
    });
    expect(claude.settings().permissions).toEqual({
      allow: ['mcp__jarvis'],
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
    });
  });

  it('lets commands reach a host the owner allows, in a work session already running', async () => {
    const { now, setup: picked } = chosen({ hosts: ['registry.npmjs.org'] });
    const s = start({ setup: picked, commands: true });
    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.options.sandbox?.network?.allowedDomains).toEqual(['registry.npmjs.org']);
    await claude.hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm view vitest' } });
    expect(claude.flags).toEqual([]);
    now.hosts = ['registry.npmjs.org', '*.github.com'];
    await claude.hook('PreToolUse', { tool_name: 'Read', tool_input: {} });
    expect(claude.flags).toEqual([]);
    await claude.hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'git ls-remote' } });
    expect(claude.flags).toHaveLength(1);
    const applied = claude.flags[0]?.sandbox as NonNullable<Options['sandbox']>;
    expect(applied.network).toEqual({ strictAllowlist: true, allowedDomains: ['registry.npmjs.org', '*.github.com'] });
    expect(applied.filesystem).toEqual(claude.options.sandbox?.filesystem);
    expect(applied.enabled).toBe(true);
    await claude.hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'git ls-remote' } });
    expect(claude.flags).toHaveLength(1);
    now.hosts = [];
    await claude.hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'curl example.com' } });
    expect(claude.flags[1]).toMatchObject({ sandbox: { network: { allowedDomains: [] } } });
    const { claude: same } = await turn(s, 'next', 'k2');
    expect(same).toBe(claude);
    expect(s.claudes).toHaveLength(1);
  });

  it('asks on the card every time before a command runs outside the sandbox, whatever the permission mode', async () => {
    for (const mode of ['auto', 'bypassPermissions'] as const) {
      const s = start({ setup: chosen({ permissionMode: mode }).setup, commands: true });
      const { claude } = await sent(s, 'go', 'k1');
      const outside = { command: 'gh pr list', description: 'List pull requests', dangerouslyDisableSandbox: true };
      const first = claude.hook('PreToolUse', { tool_name: 'Bash', tool_input: outside });
      const card = await answer(s, 1, ALLOW);
      expect(card).toMatchObject({ kind: 'permission', options: permissionOptions(ja) });
      expect(card.question).toContain('サンドボックスの外');
      expect(card.question).toContain('List pull requests');
      expect(card.detail).toContain('gh pr list');
      expect(await first).toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow' } });
      const second = claude.hook('PreToolUse', { tool_name: 'Bash', tool_input: outside });
      await answer(s, 2, DENY);
      expect(await second).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
      expect(await claude.hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } })).toEqual({});
      await current?.cleanup();
      current = null;
    }
  });

  it('runs a command outside the sandbox the owner always allowed without asking, after a restart too', async () => {
    const kept = new Map<string, string>();
    const store = {
      setting: (key: string) => kept.get(key) ?? null,
      setSetting: (key: string, value: string) => void kept.set(key, value),
    };
    const outside = (command: string) => ({
      tool_name: 'Bash',
      tool_input: { command, dangerouslyDisableSandbox: true },
    });
    const allowed = { hookSpecificOutput: { permissionDecision: 'allow' } };

    const s = start({ setup: new OwnerSetup(store), commands: true });
    const { claude } = await sent(s, 'go', 'k1');
    const first = claude.hook('PreToolUse', outside('gh pr view 199 --json title'));
    const card = (await answer(s, 1, 'always-2')) as { options: { id: string; label: string }[]; detail: string };
    expect(card.options.map((option) => option.id)).toEqual([ALLOW, ALWAYS, 'always-1', 'always-2', 'always-3', DENY]);
    expect(card.options.map((option) => option.label).slice(2, 5)).toEqual([
      '「gh pr view …」を常に許可',
      '「gh pr …」を常に許可',
      '「gh …」を常に許可',
    ]);
    expect(card.detail).toContain('同じ一行');
    expect(await first).toMatchObject(allowed);
    const exact = claude.hook('PreToolUse', outside('bun run test 2>&1 | tail -5'));
    const mixed = (await answer(s, 2, ALWAYS)) as { options: { id: string }[] };
    expect(mixed.options.map((option) => option.id)).toEqual([ALLOW, ALWAYS, DENY]);
    expect(await exact).toMatchObject(allowed);
    await current?.cleanup();
    current = null;

    const again = start({ setup: new OwnerSetup(store), commands: true });
    const { claude: restarted } = await sent(again, 'go', 'k1');
    expect(await restarted.hook('PreToolUse', outside('gh pr list --state open'))).toMatchObject(allowed);
    expect(await restarted.hook('PreToolUse', outside('  gh pr view 7  '))).toMatchObject(allowed);
    expect(await restarted.hook('PreToolUse', outside('bun run test 2>&1 | tail -5'))).toMatchObject(allowed);
    expect(eventsOf(again.store, 'c1').filter((event) => event.type === 'action')).toHaveLength(0);

    for (const [nth, command] of [
      'gh pr list; rm -rf build',
      'gh pr view $(cat id)',
      'gh pr list > out.txt',
      'gh issue list',
      'bun run test 2>&1 | tail -6',
    ].entries()) {
      const asked = restarted.hook('PreToolUse', outside(command));
      await answer(again, nth + 1, DENY);
      expect(await asked).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    }
  });

  it('never runs a command that deletes / or the home folder, whatever the owner allowed', async () => {
    const kept = new Map<string, string>();
    const owner = new OwnerSetup({
      setting: (key) => kept.get(key) ?? null,
      setSetting: (key, value) => void kept.set(key, value),
    });
    owner.allowOutsideCommand({ command: 'rm', more: true });
    const s = start({ setup: owner, commands: true });
    const { claude } = await sent(s, 'go', 'k1');
    for (const command of [
      'rm -rf /',
      'rm -rf ~',
      'sudo rm -rf "$HOME"/*',
      'cd /tmp && rm -rf /Users/owner/',
      'rm -rf -- /*',
    ]) {
      for (const outside of [true, false]) {
        const input = { command, ...(outside ? { dangerouslyDisableSandbox: true } : {}) };
        expect(await claude.hook('PreToolUse', { tool_name: 'Bash', tool_input: input })).toMatchObject({
          hookSpecificOutput: { permissionDecision: 'deny' },
        });
      }
    }
    expect(
      await claude.hook('PreToolUse', {
        tool_name: 'Bash',
        tool_input: { command: 'rm -rf ~/Jarvis/build', dangerouslyDisableSandbox: true },
      }),
    ).toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow' } });
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'action')).toHaveLength(0);
    const notices = eventsOf(s.store, 'c1').filter((event) => event.type === 'notice');
    expect(notices.at(-1)).toMatchObject({ kind: 'blocked' });
  });

  it('opens the checkout and the logs to reading while debug mode is on, and restarts Claude Code when that changes', async () => {
    let readable: string[] = [];
    const s = start({ setup: chosen({}).setup, readable: () => readable, commands: true });
    const { claude: first } = await turn(s, 'hi', 'k1');
    expect(first.settings().permissions).not.toHaveProperty('blockReadsExemptPaths');
    readable = ['/Users/owner/src/jarvish', '/Users/owner/Library/Application Support/Jarvis/wrapper.log'];
    const { claude: second } = await turn(s, 'next', 'k2', 1);
    expect(first.closed).toBe(true);
    expect(second.options.resume).toBe(first.sessionId);
    expect(second.settings().permissions).toMatchObject({ blockReadsExemptPaths: readable });
    expect(second.options.sandbox?.filesystem?.allowRead).toEqual(expect.arrayContaining(readable));
  });

  it('signs in with the owner’s own login unless they picked the API key', async () => {
    const s = start({ setup: chosen({}).setup });
    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.settings().apiKeyHelper).toBeUndefined();
    expect(claude.env().ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('reads the API key from the Keychain through apiKeyHelper, never from its environment or files', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'not-a-real-key');
    const s = start({ setup: chosen({ auth: 'api-key' }).setup });
    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.settings().apiKeyHelper).toBe(API_KEY_HELPER);
    expect(claude.settings().apiKeyHelper).toMatch(/^\/usr\/bin\/security find-generic-password -s \S+ -a \S+ -w$/);
    expect(claude.env().ANTHROPIC_API_KEY).toBeUndefined();
    expect(readFileSync(claude.options.extraArgs?.['mcp-config'] as string, 'utf8')).not.toContain('not-a-real-key');
  });

  it('starts Claude Code again on the same session when the owner changes the way in', async () => {
    const { now, setup: picked } = chosen({});
    const s = start({ setup: picked });
    const { claude: first } = await turn(s, 'hi', 'k1');
    now.auth = 'api-key';
    const { claude: second } = await turn(s, 'next', 'k2', 1);
    expect(first.closed).toBe(true);
    expect(second.settings().apiKeyHelper).toBe(API_KEY_HELPER);
    expect(second.options.resume).toBe(first.sessionId);
  });

  it('starts in the permission mode the owner picked, again on the same session when they change it', async () => {
    const { now, setup: picked } = chosen({ permissionMode: 'default' });
    const s = start({ setup: picked });
    const { claude: first } = await turn(s, 'hi', 'k1');
    expect(first.options.permissionMode).toBe('default');
    expect(first.settings().skipAutoPermissionPrompt).toBeUndefined();
    now.permissionMode = 'auto';
    const { claude: second } = await turn(s, 'next', 'k2', 1);
    expect(first.closed).toBe(true);
    expect(second.options.permissionMode).toBe('auto');
    expect(second.options.resume).toBe(first.sessionId);
    expect(second.settings().skipAutoPermissionPrompt).toBe(true);
  });

  it('runs a session that asks for its own permission mode in it, whatever the owner picked', async () => {
    const s = start({ setup: chosen({ permissionMode: 'bypassPermissions' }).setup, runMode: 'default' });
    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.options.permissionMode).toBe('default');
    expect(claude.options.allowDangerouslySkipPermissions).toBeUndefined();
    expect(claude.options.canUseTool).toBeDefined();
  });

  it('asks on the card itself before an MCP tool that asks first, when the owner picked never ask', async () => {
    let dirs: string[] = [];
    const settings = settingsMap();
    const s = start({
      setup: chosen({ permissionMode: 'bypassPermissions' }).setup,
      plugins: { dirs: () => dirs },
      permissions: new ToolPermissions({ settings, pluginDirs: () => dirs }),
    });
    dirs = [pluginWithServer(s, 'notes')];
    const { claude } = await sent(s, 'go', 'k1');
    expect(claude.options.permissionMode).toBe('bypassPermissions');
    expect(claude.options.allowDangerouslySkipPermissions).toBe(true);
    expect(claude.options.canUseTool).toBeUndefined();
    const call = () => claude.hook('PreToolUse', { tool_name: 'mcp__plugin_notes_notes__write', tool_input: {} });
    const first = call();
    await answer(s, 1, ALLOW);
    expect(await first).toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow' } });
    const second = call();
    await answer(s, 2, DENY);
    expect(await second).toMatchObject({ hookSpecificOutput: { permissionDecision: 'deny' } });
    expect(await claude.hook('PreToolUse', { tool_name: 'Bash', tool_input: {} })).toEqual({});
  });

  it('keeps Claude Code’s own memory off: Jarvis’s memory is its plugin', async () => {
    const s = start({ setup: chosen({}).setup });
    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.env().CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('1');
  });

  it('always turns Code Mode on in the settings’ env, never asking, whatever the owner’s shell says', async () => {
    vi.stubEnv('CLAUDE_CODE_EXPERIMENTAL_CODE_MODE', '0');
    vi.stubEnv('JARVIS_CLAUDE_CODE_MODE', '0');
    const s = start({ setup: chosen({}).setup });
    const { claude } = await turn(s, 'hi', 'k1');
    expect(claude.settings().env).toEqual({
      CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '0',
      CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: '1',
    });
    expect(claude.env().CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBeUndefined();
    expect(eventsOf(s.store, 'c1').some((e) => e.type === 'action')).toBe(false);
  });
});

describe('permission questions', () => {
  it('says what will happen, without the tool name', () => {
    expect(permissionQuestion('Edit', { file_path: '/Users/me/notes.md' }, ja)).toBe(
      'ファイル /Users/me/notes.md を書き換えますが、いいですか？',
    );
    expect(permissionQuestion('WebFetch', { url: 'https://example.com/a?b' }, ja)).toBe(
      'example.com のページを読みますが、いいですか？',
    );
    expect(permissionQuestion('Bash', { command: 'x'.repeat(300) }, ja)).toMatch(/…）が、いいですか？$/);
  });

  it('asks in English when the owner picked English', () => {
    expect(permissionQuestion('Edit', { file_path: '/Users/me/notes.md' }, en)).toBe(
      'Can I change the file /Users/me/notes.md?',
    );
    expect(permissionQuestion('mcp__notion__search', {}, en)).toBe('Can I use search of notion?');
    expect(blockedMessage('WebSearch', {}, en)).toBe("Auto mode's safety check stopped this: Search the web.");
  });

  it('shows a command as itself on the card', () => {
    const request = permissionRequest(
      'Bash',
      { command: 'ls node_modules/agent-desktop', description: 'Check whether the agent-desktop package is installed' },
      ja,
    );
    expect(request).toEqual({
      kind: 'permission',
      question: 'コマンドを実行します（Check whether the agent-desktop package is installed）が、いいですか？',
      options: permissionOptions(ja),
      detail: 'ls node_modules/agent-desktop',
    });
    expect(permissionRequest('Edit', { file_path: '/a.md' }, ja)).not.toHaveProperty('detail');
  });
});

function pluginWithServer(s: Setup, name: string): string {
  const plugin = join(s.dir, 'picked', name);
  mkdirSync(join(plugin, '.claude-plugin'), { recursive: true });
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name }));
  writeFileSync(
    join(plugin, '.mcp.json'),
    JSON.stringify({ mcpServers: { [name]: { command: 'node', args: ['s.mjs'] } } }),
  );
  return plugin;
}

function settingsMap() {
  const kept = new Map<string, string>();
  return {
    setting: (key: string) => kept.get(key) ?? null,
    setSetting: (key: string, value: string) => void kept.set(key, value),
  };
}

async function answer(
  s: Setup,
  nth: number,
  choice: string,
  values?: Record<string, string>,
): Promise<Record<string, unknown>> {
  const action = await waitFor(() => eventsOf(s.store, 'c1').filter((e) => e.type === 'action')[nth - 1]);
  await s.app.request(`/conversations/c1/answers/${(action as { actionId: string }).actionId}`, {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify(values ? { choice, values } : { choice }),
  });
  return action as unknown as Record<string, unknown>;
}

describe('MCP tools the owner sets', () => {
  it('lets a tool run from the card’s 「常に許可」 on, without starting Claude Code again', async () => {
    let dirs: string[] = [];
    const settings = settingsMap();
    const s = start({
      plugins: { dirs: () => dirs },
      permissions: new ToolPermissions({ settings, pluginDirs: () => dirs }),
    });
    dirs = [pluginWithServer(s, 'notes')];
    const { claude } = await sent(s, 'go', 'k1');
    const call = () => claude.hook('PreToolUse', { tool_name: 'mcp__plugin_notes_notes__write', tool_input: {} });
    expect(await call()).toMatchObject({ hookSpecificOutput: { permissionDecision: 'ask' } });
    const deciding = claude.canUseTool('mcp__plugin_notes_notes__write', { text: 'x' });
    const action = await answer(s, 1, ALWAYS);
    expect(action.options).toEqual(alwaysOptions(ja));
    expect(await deciding).toEqual({ behavior: 'allow', updatedInput: { text: 'x' } });
    expect(await call()).toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow' } });
    expect(JSON.parse(settings.setting('plugin-tools-allowed') ?? '{}')).toEqual({ plugin_notes_notes: ['write'] });
    expect(s.claudes).toHaveLength(1);
  });
});

describe('an MCP server’s request for input', () => {
  const elicit = (extra: Record<string, unknown>) => ({
    serverName: 'notion',
    message: 'Notion にサインインしてください',
    ...extra,
  });

  async function run(s: ReturnType<typeof start>, request: Record<string, unknown>) {
    const { claude } = await sent(s, 'go', 'k1');
    const onElicitation = claude.options.onElicitation;
    if (!onElicitation) throw new Error('no onElicitation');
    return onElicitation(request as never, { signal: new AbortController().signal, requestId: 'r1' });
  }

  it('opens the sign-in page only on the owner’s yes, then accepts', async () => {
    const opened: string[] = [];
    const s = start({ openUrl: async (url) => (opened.push(url), true) });
    const output = run(s, elicit({ mode: 'url', url: 'https://notion.example/oauth?x=1' }));
    const action = await answer(s, 1, ALLOW);
    expect(action).toMatchObject({ kind: 'permission', options: permissionOptions(ja) });
    expect(action.detail).toContain('https://notion.example/oauth?x=1');
    expect(await output).toEqual({ action: 'accept' });
    expect(opened).toEqual(['https://notion.example/oauth?x=1']);
  });

  it('declines a page on a no, and never opens one that is not https', async () => {
    const opened: string[] = [];
    const s = start({ openUrl: async (url) => (opened.push(url), true) });
    expect(await run(s, elicit({ mode: 'url', url: 'http://notion.example/oauth' }))).toEqual({ action: 'decline' });
    expect(eventsOf(s.store, 'c1')).toContainEqual(expect.objectContaining({ type: 'notice', kind: 'blocked' }));
    expect(opened).toEqual([]);
  });

  it('asks the whole form on one card and sends what was filled in, never into the conversation', async () => {
    const s = start();
    const output = run(
      s,
      elicit({
        mode: 'form',
        requestedSchema: {
          type: 'object',
          properties: {
            confirm: { type: 'boolean', title: '公開する' },
            size: { type: 'string', title: '大きさ', enum: ['s', 'l'], enumNames: ['小', '大'] },
            name: { type: 'string', title: '名前' },
          },
          required: ['confirm', 'name'],
        },
      }),
    );
    const action = await answer(s, 1, SEND, { confirm: 'c0', size: 'c1', name: 'ノート一号' });
    expect(action).toMatchObject({ kind: 'question', detail: 'Notion にサインインしてください' });
    expect((action.fields as { id: string }[]).map((field) => field.id)).toEqual(['confirm', 'size', 'name']);
    expect(await output).toEqual({ action: 'accept', content: { confirm: true, size: 'l', name: 'ノート一号' } });
    expect(JSON.stringify(eventsOf(s.store, 'c1'))).not.toContain('ノート一号');
  });

  it('keeps the card open until the required fields are filled in, and declines on a no', async () => {
    const s = start();
    const schema = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] };
    const output = run(s, elicit({ requestedSchema: schema }));
    const action = await answer(s, 1, SEND, { name: ' ' });
    await s.app.request(`/conversations/c1/answers/${(action as { actionId: string }).actionId}`, {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ choice: 'deny' }),
    });
    expect(await output).toEqual({ action: 'decline' });
  });

  it('turns down a form it cannot take, and cancels one nobody answers', async () => {
    const picks = start();
    expect(
      await run(
        picks,
        elicit({ requestedSchema: { type: 'object', properties: { tags: { type: 'array' } }, required: ['tags'] } }),
      ),
    ).toEqual({ action: 'decline' });
    await picks.cleanup();

    const quiet = start({ actionTimeoutMs: 30 });
    expect(await run(quiet, elicit({ requestedSchema: { type: 'object', properties: {} } }))).toEqual({
      action: 'cancel',
    });
  });
});

describe('tidying dictated words', () => {
  it("uses a Claude Code of its own, with no tools, settings or Claude's sign-in variables", async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'not-a-real-key');
    const s = start();
    const before = s.claudes.length;
    const answer = s.harness.tidy({ system: 'Tidy.', prompt: 'Dictated: はい', signal: new AbortController().signal });
    const claude = await waitFor(() => (s.claudes.length > before ? s.claudes.at(-1) : undefined));
    await waitFor(() => claude.taken.length > 0);
    expect(claude.taken[0]?.message.content).toBe('Dictated: はい');
    claude.emit({ type: 'result', subtype: 'success', result: 'はい。' });
    expect(await answer).toBe('はい。');
    expect(claude.options).toMatchObject({
      tools: [],
      settingSources: [],
      systemPrompt: 'Tidy.',
      model: 'claude-haiku-5-5',
    });
    expect(claude.options.env?.ANTHROPIC_API_KEY).toBeUndefined();
    s.harness.warmTidy('Tidy.');
    expect(s.claudes.length).toBe(before + 1);
  });
});

describe('a judgement for dreaming', () => {
  it("asks Claude Code with no tools, settings or session of its own, and answers with the plan's object", async () => {
    const s = start({ setup: { auth: () => 'api-key' } });
    const schema = { type: 'object' };
    const answer = s.harness.judge({ system: 'Dream.', prompt: 'The day.', schema });
    const claude = s.claudes.at(-1);
    if (!claude) throw new Error('no claude');
    claude.emit({ type: 'result', subtype: 'success', structured_output: { add: [] } });
    expect(await answer).toEqual({ add: [] });
    expect(claude.closed).toBe(true);
    expect(claude.options).toMatchObject({
      tools: [],
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      systemPrompt: 'Dream.',
      outputFormat: { type: 'json_schema', schema },
      settings: { apiKeyHelper: expect.any(String) },
    });
    expect(claude.options.mcpServers).toBeUndefined();
    expect(claude.options.env?.ANTHROPIC_API_KEY).toBeUndefined();
    await waitFor(() => claude.taken.length > 0);
    expect(claude.taken[0]?.message.content).toBe('The day.');
  });

  it('fails when Claude Code gives no plan', async () => {
    const s = start();
    const answer = s.harness.judge({ system: 'Dream.', prompt: 'The day.', schema: {} });
    s.claudes.at(-1)?.emit({ type: 'result', subtype: 'error_max_turns' });
    await expect(answer).rejects.toThrow('error_max_turns');
  });
});
