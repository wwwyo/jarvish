import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PermissionMode } from '../../src/permission-mode.ts';
import type { AlwaysContext, AlwaysLoaded } from '../../wrapper/always.ts';
import { ALLOW, ALWAYS, alwaysOptions, DENY, permissionOptions, spokenQuestion } from '../../wrapper/answers.ts';
import { ClaudeCodeHarness, type ClaudeSetup, HOOK_SCRIPT, skillsFolder } from '../../wrapper/claude-code/harness.ts';
import type { Pty, PtyOptions } from '../../wrapper/claude-code/pty.ts';
import { blockedMessage, permissionQuestion, permissionRequest } from '../../wrapper/claude-code/questions.ts';
import { codeModeOptIn, lastWords, stripAnsi, trustPrompt } from '../../wrapper/claude-code/screen.ts';
import type { ModelChoice } from '../../wrapper/events.ts';
import type { Extensions } from '../../wrapper/extensions.ts';
import { API_KEY_HELPER } from '../../wrapper/keychain.ts';
import { ToolPermissions } from '../../wrapper/tool-permissions.ts';
import { en, ja } from '../../wrapper/words/index.ts';
import { clientHeaders, eventsOf, HOST, type Setup, setup, waitFor } from './helpers.ts';

/** A ${NAME} reference, written out. */
const variable = (name: string) => `\${${name}}`;

/** Stands in for the terminal running `claude`. */
class FakePty implements Pty {
  written: string[] = [];
  #data: ((data: string) => void)[] = [];
  #exit: ((exit: { exitCode: number }) => void)[] = [];
  killed = false;
  readonly args: string[];
  readonly options: PtyOptions;
  constructor(args: string[], options: PtyOptions) {
    this.args = args;
    this.options = options;
  }
  write(data: string) {
    this.written.push(data);
  }
  onData(listener: (data: string) => void) {
    this.#data.push(listener);
  }
  onExit(listener: (exit: { exitCode: number }) => void) {
    this.#exit.push(listener);
  }
  kill() {
    this.killed = true;
  }
  print(data: string) {
    for (const listener of this.#data) listener(data);
  }
  exit(exitCode: number) {
    for (const listener of this.#exit) listener({ exitCode });
  }
}

let current: (Setup & { ptys: FakePty[]; harness: ClaudeCodeHarness }) | null = null;
afterEach(async () => {
  vi.unstubAllEnvs();
  await current?.cleanup();
  current = null;
});

function start(
  options: {
    askTimeoutMs?: number;
    readyTimeoutMs?: number;
    acceptTimeoutMs?: number;
    stallTimeoutMs?: number;
    codeMode?: boolean;
    extensions?: Extensions;
    models?: ModelChoice[];
    always?: AlwaysContext;
    setup?: ClaudeSetup;
    plugins?: { dirs(): string[] };
    permissions?: ToolPermissions;
    openUrl?: (url: string) => Promise<boolean>;
  } = {},
) {
  const ptys: FakePty[] = [];
  let harness!: ClaudeCodeHarness;
  const base = setup(
    {
      name: 'claude-code',
      get models() {
        return harness.models;
      },
      start: (context) => harness.start(context),
    },
    { hooks: (token, payload) => harness.handleHook(token, payload), askTimeoutMs: options.askTimeoutMs },
  );
  harness = new ClaudeCodeHarness({
    claudeBin: 'claude',
    dataDir: base.dir,
    workDir: join(base.dir, 'work'),
    hookUrl: `http://${HOST}/hooks`,
    instructions: 'あなたは Jarvis。',
    askTimeoutMs: options.askTimeoutMs ?? 5_000,
    readyTimeoutMs: options.readyTimeoutMs ?? 2_000,
    acceptTimeoutMs: options.acceptTimeoutMs ?? 500,
    dialogSettleMs: 10,
    ...(options.stallTimeoutMs ? { stallTimeoutMs: options.stallTimeoutMs } : {}),
    codeMode: options.codeMode,
    ...(options.setup ? { setup: options.setup } : {}),
    ...(options.models ? { models: options.models } : {}),
    always: options.always,
    ...(options.plugins ? { plugins: options.plugins } : {}),
    ...(options.permissions ? { permissions: options.permissions } : {}),
    ...(options.openUrl ? { openUrl: options.openUrl } : {}),
    ...(options.extensions
      ? { extensions: { extensions: () => structuredClone(options.extensions as Extensions) } }
      : {}),
    nodeBin: '/usr/bin/node',
    spawn: (_file, args, ptyOptions) => {
      const pty = new FakePty(args, ptyOptions);
      ptys.push(pty);
      return pty;
    },
  });
  current = { ...base, ptys, harness };
  return current;
}

/** What hook.mjs would post for this terminal. */
async function hook(s: Setup, pty: FakePty, payload: Record<string, unknown>): Promise<Response> {
  return await s.app.request('/hooks', {
    method: 'POST',
    headers: { host: HOST, authorization: `Bearer ${pty.options.env.JARVIS_HOOK_TOKEN}` },
    body: JSON.stringify(payload),
  });
}

function send(s: Setup, text: string, key: string) {
  return s.app.request('/conversations/c1/messages', {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ text, key }),
  });
}

/** Plays Claude Code: starts, takes the words when Enter arrives, then calls `then`. */
function behave(s: Setup, pty: FakePty, then: (pty: FakePty) => Promise<unknown> | undefined) {
  void hook(s, pty, { hook_event_name: 'SessionStart', source: 'startup' });
  const write = pty.write.bind(pty);
  pty.write = (data) => {
    write(data);
    if (data === '\r') {
      void hook(s, pty, { hook_event_name: 'UserPromptSubmit', prompt: 'x' }).then(() => then(pty));
    }
  };
}

describe('Claude Code in a hidden terminal', () => {
  it('leaves every provider key out of Claude Code’s environment', async () => {
    vi.stubEnv('OPENROUTER_API_KEY', 'not-a-real-key');
    vi.stubEnv('ANTHROPIC_API_KEY', 'not-a-real-key');
    try {
      const s = start();
      const sending = send(s, 'hi', 'k1');
      const pty = await waitFor(() => s.ptys[0]);
      behave(s, pty, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
      await sending;
      expect(pty.options.env.OPENROUTER_API_KEY).toBeUndefined();
      expect(pty.options.env.ANTHROPIC_API_KEY).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('starts claude apart from the owner’s own setup, with the hooks and only the jarvis MCP server', async () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
    const s = start();
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    await sending;

    const args = pty.args;
    expect(args).toEqual(expect.arrayContaining(['--setting-sources', 'project', '--strict-mcp-config']));
    // Auto mode unless the owner picks another, with Claude Code's own opt-in about it answered by the settings file.
    expect(args).toEqual(expect.arrayContaining(['--permission-mode', 'auto']));
    expect(args[args.indexOf('--session-id') + 1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(args[args.indexOf('--append-system-prompt') + 1]).toBe('あなたは Jarvis。');

    // The owner's own Claude Code folder and login, but none of its CLAUDE.md or claude.ai MCP servers.
    expect(pty.options.env.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(pty.options.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('1');
    expect(pty.options.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS).toBe('1');
    expect(pty.options.env.ENABLE_CLAUDEAI_MCP_SERVERS).toBe('false');
    expect(pty.options.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBe('0');
    expect(pty.options.env.ANTHROPIC_API_KEY).toBeUndefined();
    // The PATH the app gave the wrapper (the login shell's), so `claude` and the servers' commands are found.
    expect(pty.options.env.PATH).toBe(process.env.PATH);
    expect(pty.options.cwd).toBe(join(s.dir, 'work'));

    const settings = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1] as string, 'utf8'));
    expect(Object.keys(settings.hooks).sort()).toEqual([
      'Elicitation',
      'Notification',
      'PermissionDenied',
      'PermissionRequest',
      'PostToolUse',
      'PostToolUseFailure',
      'PreToolUse',
      'SessionStart',
      'Stop',
      'StopFailure',
      'UserPromptSubmit',
    ]);
    expect(settings.hooks.Stop[0].hooks[0].command).toBe(`'/usr/bin/node' '${HOOK_SCRIPT}'`);
    expect(settings.permissions.allow).toEqual(['mcp__jarvis']);
    expect(settings.skipAutoPermissionPrompt).toBe(true);
    // Agent Teams stays off even when the owner's own settings turn it on: Code Mode does not work with it.
    expect(settings.env).toEqual({ CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '0' });
    expect(settings.statusLine).toEqual({
      type: 'command',
      command: `'/usr/bin/node' '${HOOK_SCRIPT}' status`,
      padding: 0,
    });

    const mcp = JSON.parse(readFileSync(args[args.indexOf('--mcp-config') + 1] as string, 'utf8'));
    expect(Object.keys(mcp.mcpServers)).toEqual(['jarvis']);
    expect(mcp.mcpServers.jarvis.url).toBe(`http://${HOST}/mcp`);
  });

  it('keeps the owner’s own Claude Code folder when their shell names one', async () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/Users/owner/.claude-work');
    const s = start();
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    await sending;
    expect(pty.options.env.CLAUDE_CONFIG_DIR).toBe('/Users/owner/.claude-work');
    expect(pty.args).toEqual(expect.arrayContaining(['--setting-sources', 'project']));
  });

  it('pastes the words, and turns Stop into the answer and the end of the turn', async () => {
    const s = start();
    const sending = send(s, '一行目\n二行目\u001b[2J', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, async (p) => {
      await hook(s, p, { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {} });
      await hook(s, p, { hook_event_name: 'PreToolUse', tool_name: 'mcp__jarvis__show_ui', tool_input: {} });
      await hook(s, p, { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {} });
      await hook(s, p, { hook_event_name: 'Stop', last_assistant_message: ' 答えです。 ' });
    });
    const { turnId } = (await (await sending).json()) as { turnId: string };

    // Line breaks stay inside the paste; escapes in the words are removed.
    expect(pty.written[0]).toBe('\u001b[200~一行目\n二行目[2J\u001b[201~');
    expect(pty.written[1]).toBe('\r');

    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    expect(eventsOf(s.store, 'c1')).toEqual([
      { type: 'turn-start', turnId, text: '一行目\n二行目\u001b[2J' },
      { type: 'tool', turnId, phase: 'start', name: 'Read', label: 'ファイルを読む' },
      { type: 'tool', turnId, phase: 'end', name: 'Read', label: 'ファイルを読む' },
      { type: 'text-delta', turnId, text: '答えです。' },
      { type: 'turn-end', turnId, reason: 'completed' },
    ]);
  });

  it('tells Claude Code with each message the language the owner picked', async () => {
    const s = start();
    s.store.setLanguage('en');
    const sending = send(s, 'hello', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, () => undefined);
    await sending;
    const told = async () =>
      (await (await hook(s, pty, { hook_event_name: 'UserPromptSubmit', prompt: 'x' })).json()) as {
        hookSpecificOutput: { hookEventName: string; additionalContext: string };
      };
    const first = await told();
    expect(first.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    expect(first.hookSpecificOutput.additionalContext).toContain('is English.');
    s.store.setLanguage('ja');
    expect((await told()).hookSpecificOutput.additionalContext).toContain('is Japanese');
  });

  it('asks the owner before a risky step and answers the hook with their allow', async () => {
    const s = start();
    let decision: unknown = null;
    const sending = send(s, 'go', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, async (p) => {
      const res = await hook(s, p, {
        hook_event_name: 'PermissionRequest',
        tool_name: 'Bash',
        tool_input: { command: 'rm -rf build', description: 'build フォルダを消す' },
      });
      decision = await res.json();
    });
    await sending;
    const ask = await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'ask'));
    expect(ask).toMatchObject({
      kind: 'permission',
      question: 'コマンドを実行します（build フォルダを消す）が、いいですか？',
      options: permissionOptions(ja),
      detail: 'rm -rf build',
      spoken: 'コマンドを実行しますが、いいですか？',
    });

    await s.app.request(`/conversations/c1/answers/${(ask as { askId: string }).askId}`, {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ choice: ALLOW }),
    });
    await waitFor(() => decision);
    expect(decision).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    });
  });

  it('answers no when the owner does not answer in time', async () => {
    const s = start({ askTimeoutMs: 30 });
    let decision: unknown = null;
    const sending = send(s, 'go', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, async (p) => {
      const res = await hook(s, p, { hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: {} });
      decision = await res.json();
    });
    await sending;
    await waitFor(() => decision);
    expect(decision).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } });
  });

  it('answers a spoken no to a permission question with deny', async () => {
    const s = start();
    let decision: unknown = null;
    const sending = send(s, 'go', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, async (p) => {
      const res = await hook(s, p, { hook_event_name: 'PermissionRequest', tool_name: 'Write', tool_input: {} });
      decision = await res.json();
    });
    await sending;
    await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'ask'));
    const words = await send(s, 'やめて', 'k2');
    expect(await words.json()).toMatchObject({ choice: DENY });
    await waitFor(() => decision);
    expect(decision).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } });
    // The words answered the question; they never reached Claude Code.
    expect(pty.written.filter((data) => data.includes('やめて'))).toEqual([]);
  });

  it('answers Claude Code’s own AskUserQuestion with the picked label, skipping its terminal dialog', async () => {
    const s = start();
    let output: unknown = null;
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
    const sending = send(s, 'go', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, async (p) => {
      const res = await hook(s, p, {
        hook_event_name: 'PreToolUse',
        tool_name: 'AskUserQuestion',
        tool_input: { questions },
      });
      output = await res.json();
    });
    await sending;
    const ask = await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'ask'));
    expect(ask).toMatchObject({
      kind: 'question',
      question: 'Which city?',
      options: [
        { id: 'option-1', label: '東京' },
        { id: 'option-2', label: '大阪' },
      ],
    });
    expect(await (await send(s, '大阪', 'k2')).json()).toMatchObject({ choice: 'option-2' });
    await waitFor(() => output);
    expect(output).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
        updatedInput: { questions, answers: { 'Which city?': '大阪' } },
      },
    });
    expect(eventsOf(s.store, 'c1').some((e) => e.type === 'tool')).toBe(false);
  });

  it('ends the turn and tells the owner when it stops on an API error', async () => {
    const s = start();
    const sending = send(s, 'go', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, (p) => hook(s, p, { hook_event_name: 'StopFailure', error: 'rate_limit' }));
    const { turnId } = (await (await sending).json()) as { turnId: string };
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    const events = eventsOf(s.store, 'c1');
    expect(events).toContainEqual(expect.objectContaining({ type: 'notice', kind: 'limit' }));
    expect(events.at(-1)).toEqual({ type: 'turn-end', turnId, reason: 'failed' });
  });

  it('tells the owner when auto mode blocked a step, and ends a failed tool', async () => {
    const s = start();
    const sending = send(s, 'go', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, async (p) => {
      await hook(s, p, { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} });
      await hook(s, p, {
        hook_event_name: 'PostToolUseFailure',
        tool_name: 'Bash',
        tool_input: {},
        error: 'Exit code 1',
      });
      await hook(s, p, {
        hook_event_name: 'PermissionDenied',
        tool_name: 'Bash',
        tool_input: { command: 'rm -rf /tmp/build', description: 'build を消す' },
        reason: '[Irreversible Local Destruction]',
      });
    });
    const { turnId } = (await (await sending).json()) as { turnId: string };
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'notice'));
    const events = eventsOf(s.store, 'c1');
    expect(events).toContainEqual({ type: 'tool', turnId, phase: 'end', name: 'Bash', label: 'コマンドを実行' });
    expect(events).toContainEqual({
      type: 'notice',
      kind: 'blocked',
      message: '「コマンドを実行します（build を消す）」は自動モードの安全確認で止められました。',
    });
  });

  it('stops the turn with Escape', async () => {
    const s = start();
    const sending = send(s, 'long', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, () => undefined);
    const { turnId } = (await (await sending).json()) as { turnId: string };
    await s.app.request('/conversations/c1/abort', { method: 'POST', headers: clientHeaders() });
    expect(pty.written.at(-1)).toBe('\u001b');
    expect(eventsOf(s.store, 'c1')).toContainEqual({ type: 'turn-end', turnId, reason: 'aborted' });

    // A Stop that arrives late for the stopped turn changes nothing.
    await hook(s, pty, { hook_event_name: 'Stop', last_assistant_message: 'late' });
    expect(eventsOf(s.store, 'c1').some((e) => e.type === 'text-delta')).toBe(false);
  });

  it('stops at once while Claude Code is still starting, and starts it afresh for the next message', async () => {
    const s = start({ readyTimeoutMs: 60_000 });
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    const turnId = await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'turn-start')?.turnId);
    const at = Date.now();
    const stop = await s.app.request('/conversations/c1/abort', { method: 'POST', headers: clientHeaders() });
    expect(stop.status).toBeLessThan(300);
    await sending;
    expect(Date.now() - at).toBeLessThan(1_000);
    expect(pty.killed).toBe(true);
    expect(eventsOf(s.store, 'c1').filter((e) => e.type === 'turn-end')).toEqual([
      { type: 'turn-end', turnId, reason: 'aborted' },
    ]);

    const second = send(s, 'again', 'k2');
    const fresh = await waitFor(() => s.ptys[1]);
    behave(s, fresh, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    await second;
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'text-delta'));
    expect(eventsOf(s.store, 'c1').at(-1)).toMatchObject({ type: 'turn-end', reason: 'completed' });
  });

  it('stops at once while something on Claude Code’s screen holds the words', async () => {
    const s = start({ acceptTimeoutMs: 60_000 });
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    void hook(s, pty, { hook_event_name: 'SessionStart', source: 'startup' });
    await waitFor(() => pty.written.includes('\r'));
    await s.app.request('/conversations/c1/abort', { method: 'POST', headers: clientHeaders() });
    await sending;
    expect(pty.killed).toBe(true);
    expect(eventsOf(s.store, 'c1').at(-1)).toMatchObject({ type: 'turn-end', reason: 'aborted' });
  });

  it('starts no Claude Code when stopped while the setup is still read', async () => {
    let checked = () => {};
    const setup = {
      auth: () => 'subscription',
      codeMode: () => 'off',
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
    // The one started with the conversation, stopped; none started after the stop.
    expect(s.ptys).toHaveLength(1);
    expect(s.ptys[0]?.killed).toBe(true);
    expect(eventsOf(s.store, 'c1').at(-1)).toMatchObject({ type: 'turn-end', reason: 'aborted' });
  });

  it('says what the screen shows when Claude Code does not start, and starts it afresh next time', async () => {
    const s = start({ readyTimeoutMs: 50 });
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    pty.print('\u001b[1m Make auto mode your default permission mode? \u001b[0m\r\n ❯ Yes \r\n No, keep default\r\n');
    await sending;
    const notice = eventsOf(s.store, 'c1').find((e) => e.type === 'notice');
    expect(notice).toMatchObject({
      kind: 'stopped',
      message:
        'Claude Code が起動しません。インストールとサインインを確かめてください。 画面の表示:「Make auto mode your default permission mode? / ❯ Yes / No, keep default」',
    });
    expect(eventsOf(s.store, 'c1').at(-1)).toMatchObject({ type: 'turn-end', reason: 'failed' });
    expect(pty.killed).toBe(true);
    send(s, 'again', 'k2');
    await waitFor(() => s.ptys[1]);
  });

  it('ends a turn whose screen stands still, saying what it shows, unless a question waits on the owner', async () => {
    const s = start({ stallTimeoutMs: 200, askTimeoutMs: 2_000 });
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    let asked: Promise<Response> | null = null;
    behave(s, pty, (p) => {
      asked = hook(s, p, { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls' } });
      return undefined;
    });
    await sending;
    // The question waits on the owner well past the still time: no stall.
    const ask = await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'ask'));
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end')).toBe(false);
    await s.app.request(`/conversations/c1/answers/${(ask as { askId: string }).askId}`, {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ choice: ALLOW }),
    });
    await asked;
    pty.print('Auto mode is unavailable for your plan\r\n');
    const end = await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'turn-end'), 3_000);
    expect(end).toMatchObject({ reason: 'failed' });
    expect(eventsOf(s.store, 'c1')).toContainEqual({
      type: 'notice',
      kind: 'stopped',
      message:
        'Claude Code が途中で動かなくなったので、この返事を止めました。次に話しかけると起動し直します。 画面の表示:「Auto mode is unavailable for your plan」',
    });
    expect(pty.killed).toBe(true);
  });

  it('keeps a turn going while Claude Code keeps drawing', async () => {
    const s = start({ stallTimeoutMs: 150 });
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, () => undefined);
    await sending;
    for (let i = 0; i < 8; i += 1) {
      pty.print(`✻ Thinking… (${i}s)\r`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end')).toBe(false);
    await hook(s, pty, { hook_event_name: 'Stop', last_assistant_message: 'done' });
    expect(eventsOf(s.store, 'c1').at(-1)).toMatchObject({ type: 'turn-end', reason: 'completed' });
    expect(pty.killed).toBe(false);
  });

  it('passes the sign-in link Claude Code prints on as a notice', async () => {
    const s = start({ readyTimeoutMs: 100 });
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    pty.print('\u001b[1mBrowser didn’t open? Use the url below to sign in:\u001b[0m\r\n');
    pty.print('https://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz\r\n');
    await sending;
    const events = eventsOf(s.store, 'c1');
    expect(events).toContainEqual({
      type: 'notice',
      kind: 'sign-in',
      message: 'Jarvis があなたの Claude のアカウントに一度サインインする必要があります。',
      url: 'https://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz',
    });
    expect(events.at(-1)).toMatchObject({ type: 'turn-end', reason: 'failed' });
  });

  it('tells the owner when Claude Code stops mid-turn, and resumes the session on the next message', async () => {
    const s = start();
    const first = send(s, 'a', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, () => undefined);
    await first;
    const sessionId = pty.args[pty.args.indexOf('--session-id') + 1];
    pty.exit(1);
    const events = eventsOf(s.store, 'c1');
    expect(events).toContainEqual(expect.objectContaining({ type: 'notice', kind: 'stopped' }));
    expect(events.at(-1)).toMatchObject({ type: 'turn-end', reason: 'failed' });

    const second = send(s, 'b', 'k2');
    const again = await waitFor(() => s.ptys[1]);
    behave(s, again, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    await second;
    expect(again.args[again.args.indexOf('--resume') + 1]).toBe(sessionId);
  });

  it('starts fresh when the resumed history is gone, and the waiting message still goes through', async () => {
    const s = start();
    s.store.ensureConversation('c1', 'claude-code');
    s.store.setHarnessSession('c1', 'claude-code', 'gone-session');
    const sending = send(s, 'hi', 'k1');
    const old = await waitFor(() => s.ptys[0]);
    expect(old.args[old.args.indexOf('--resume') + 1]).toBe('gone-session');
    old.exit(1);
    const fresh = await waitFor(() => s.ptys[1]);
    expect(fresh.args).not.toContain('--resume');
    behave(s, fresh, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    expect((await sending).status).toBe(202);
    await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'turn-end'));
    const events = eventsOf(s.store, 'c1');
    expect(events).toContainEqual(expect.objectContaining({ type: 'text-delta', text: 'ok' }));
    expect(events.at(-1)).toMatchObject({ type: 'turn-end', reason: 'completed' });
    // The fresh session is the one a restart resumes.
    expect(s.store.conversation('c1')?.harnessSession).toBe(fresh.args[fresh.args.indexOf('--session-id') + 1]);
  });
});

describe('what the owner adds', () => {
  it('gives Claude Code the added servers, plugins and skills, and restarts it on the same session when they change', async () => {
    vi.stubEnv('NOTION_API_KEY', 'not-a-real-key');
    vi.stubEnv('OTHER_API_KEY', 'not-a-real-key');
    try {
      const extensions: Extensions = { mcpServers: [], plugins: [], skills: [] };
      const s = start({ extensions });
      const first = send(s, 'hi', 'k1');
      const pty = await waitFor(() => s.ptys[0]);
      behave(s, pty, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
      await first;
      await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
      expect(pty.options.env.NOTION_API_KEY).toBeUndefined();

      extensions.mcpServers.push({
        name: 'notion',
        type: 'http',
        url: 'https://mcp.notion.com/mcp',
        headers: { Authorization: `Bearer ${variable('NOTION_API_KEY')}` },
        allowed: ['search'],
      });
      extensions.mcpServers.push({ name: 'files', type: 'http', url: 'https://files.example/mcp', allowed: ['*'] });
      extensions.plugins.push('/plugins/mine');
      extensions.skills.push({ name: 'weekly-report', description: '週報', body: '本文' });
      const second = send(s, 'next', 'k2');
      const again = await waitFor(() => s.ptys[1]);
      behave(s, again, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
      await second;

      expect(pty.killed).toBe(true);
      const sessionId = pty.args[pty.args.indexOf('--session-id') + 1];
      expect(again.args[again.args.indexOf('--resume') + 1]).toBe(sessionId);
      expect(again.args).toEqual(expect.arrayContaining(['--plugin-dir', '/plugins/mine', '--strict-mcp-config']));
      const mcp = JSON.parse(readFileSync(again.args[again.args.indexOf('--mcp-config') + 1] as string, 'utf8'));
      expect(Object.keys(mcp.mcpServers).sort()).toEqual(['files', 'jarvis', 'notion']);
      expect(mcp.mcpServers.notion.allowed).toBeUndefined();
      // Only the tools the owner let run without asking skip the card; the rest of notion still asks.
      const settings = JSON.parse(readFileSync(again.args[again.args.indexOf('--settings') + 1] as string, 'utf8'));
      // Which tools run without a card is decided at each call (tool-permissions.ts), so nothing else is written.
      expect(settings.permissions.allow).toEqual(['mcp__jarvis']);
      // Whatever the mode, the rest of an added server's tools ask before each call (auto mode would decide).
      const ask = async (tool: string) =>
        (await hook(s, again, { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: {} })).json();
      expect(await ask('mcp__notion__create_page')).toMatchObject({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' },
      });
      expect(await ask('mcp__plugin_mine_server__tool')).toMatchObject({
        hookSpecificOutput: { permissionDecision: 'ask' },
      });
      const allowed = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } };
      expect(await ask('mcp__notion__search')).toMatchObject(allowed);
      expect(await ask('mcp__files__read')).toMatchObject(allowed);
      expect(await ask('mcp__jarvis__show_ui')).toEqual({});
      expect(await ask('Bash')).toEqual({});
      expect(mcp.mcpServers.notion.headers.Authorization).toBe(`Bearer ${variable('NOTION_API_KEY')}`);
      // Only the key the server names reaches Claude Code.
      expect(again.options.env.NOTION_API_KEY).toBe('not-a-real-key');
      expect(again.options.env.OTHER_API_KEY).toBeUndefined();
      // Skills go into the work folder, the only skills this Claude Code reads.
      expect(readFileSync(join(skillsFolder(join(s.dir, 'work')), 'weekly-report', 'SKILL.md'), 'utf8')).toContain(
        '本文',
      );
      // Nothing changed: the next message goes to the same Claude Code.
      const third = send(s, 'more', 'k3');
      behave(s, again, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
      await third;
      expect(s.ptys).toHaveLength(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('loads the plugins picked in setup, with their MCP servers, and restarts when the picks change', async () => {
    let dirs: string[] = [];
    const s = start({ plugins: { dirs: () => dirs } });
    const plugin = join(s.dir, 'picked', 'seahorse');
    mkdirSync(join(plugin, '.claude-plugin'), { recursive: true });
    writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'seahorse' }));
    writeFileSync(
      join(plugin, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          seahorse: {
            command: 'node',
            args: [`${variable('CLAUDE_PLUGIN_ROOT')}/s.mjs`],
            env: { KEY: variable('NOTION_API_KEY') },
          },
        },
      }),
    );
    vi.stubEnv('NOTION_API_KEY', 'not-a-real-key');

    const first = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    await first;
    expect(pty.args).not.toContain('--plugin-dir');

    dirs = [plugin];
    const second = send(s, 'next', 'k2');
    const again = await waitFor(() => s.ptys[1]);
    behave(s, again, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    await second;
    expect(pty.killed).toBe(true);
    expect(again.args).toEqual(expect.arrayContaining(['--plugin-dir', plugin, '--strict-mcp-config']));
    // --strict-mcp-config leaves out a plugin's own servers, so they are written where Claude Code reads them.
    const mcp = JSON.parse(readFileSync(again.args[again.args.indexOf('--mcp-config') + 1] as string, 'utf8'));
    expect(mcp.mcpServers.plugin_seahorse_seahorse).toMatchObject({ command: 'node', args: [join(plugin, 's.mjs')] });
    expect(mcp.mcpServers.jarvis).toBeDefined();
    // A plugin's own server never lets a key through: only one the owner added does.
    expect(again.options.env.NOTION_API_KEY).toBeUndefined();
    vi.unstubAllEnvs();
  });
});

describe('what the panel shows', () => {
  it('says what each step does, leaving out the tools that draw on the panel', async () => {
    const s = start();
    const sending = send(s, 'go', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, async (p) => {
      await hook(s, p, { hook_event_name: 'PreToolUse', tool_name: 'WebSearch', tool_input: { query: '東京 天気' } });
      await hook(s, p, { hook_event_name: 'PreToolUse', tool_name: 'mcp__jarvis__show_ui', tool_input: {} });
      await hook(s, p, {
        hook_event_name: 'PreToolUse',
        tool_name: 'mcp__jarvis__browser_open',
        tool_input: { url: 'https://example.com/a?b=c' },
      });
      await hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' });
    });
    const { turnId } = (await (await sending).json()) as { turnId: string };
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    expect(eventsOf(s.store, 'c1').filter((e) => e.type === 'tool')).toEqual([
      { type: 'tool', turnId, phase: 'start', name: 'WebSearch', label: '「東京 天気」を検索' },
      { type: 'tool', turnId, phase: 'start', name: 'mcp__jarvis__browser_open', label: 'example.com を開く' },
    ]);
  });

  it('passes the model and the context from the status line on, only when they change', async () => {
    const s = start();
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    const status = {
      hook_event_name: 'StatusLine',
      model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' },
      context_window: { context_window_size: 200_000, total_input_tokens: 84_000, used_percentage: 42 },
    };
    behave(s, pty, async (p) => {
      expect((await hook(s, p, status)).status).toBe(200);
      await hook(s, p, status);
      await hook(s, p, { ...status, context_window: { context_window_size: 200_000, current_usage: null } });
      await hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' });
    });
    await sending;
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    expect(eventsOf(s.store, 'c1').filter((e) => e.type === 'status')).toEqual([
      {
        type: 'status',
        model: { id: 'claude-opus-5-5', name: 'Opus 5.5' },
        context: { used: 84_000, size: 200_000, percent: 42 },
      },
      {
        type: 'status',
        model: { id: 'claude-opus-5-5', name: 'Opus 5.5' },
        context: { used: 0, size: 200_000, percent: 0 },
      },
    ]);
  });

  it('starts with the model the owner picked, and switches on the same session at the next message', async () => {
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
    // Nothing has started yet, so nothing answers on a model older than the pick.
    expect(await listNow()).toEqual({
      choices: models,
      defaultLabel: '既定',
      selected: 'claude-opus-5-5',
      pending: false,
    });

    const first = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    await first;
    expect(pty.args[pty.args.indexOf('--model') + 1]).toBe('claude-opus-5-5');
    expect(await listNow()).toMatchObject({ selected: 'claude-opus-5-5', pending: false });

    // A pick shows as pending from the wrapper, so a reloaded panel knows which model still answers.
    expect((await pick('claude-haiku-5-5')).status).toBe(204);
    expect(await listNow()).toMatchObject({ selected: 'claude-haiku-5-5', pending: true });
    const second = send(s, 'next', 'k2');
    const again = await waitFor(() => s.ptys[1]);
    behave(s, again, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    await second;
    expect(pty.killed).toBe(true);
    expect(again.args[again.args.indexOf('--model') + 1]).toBe('claude-haiku-5-5');
    expect(again.args[again.args.indexOf('--resume') + 1]).toBe(pty.args[pty.args.indexOf('--session-id') + 1]);
    expect(await listNow()).toMatchObject({ selected: 'claude-haiku-5-5', pending: false });

    // Back to the default: no --model, so Claude Code's own (or JARVIS_CLAUDE_MODEL) applies.
    expect((await pick(null)).status).toBe(204);
    expect(await listNow()).toMatchObject({ selected: null, pending: true });
    const third = send(s, 'more', 'k3');
    const last = await waitFor(() => s.ptys[2]);
    behave(s, last, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    await third;
    expect(last.args).not.toContain('--model');
    expect(await listNow()).toMatchObject({ selected: null, pending: false });
  });
});

describe('what Jarvis always loads', () => {
  it('puts SOUL.md in the system prompt and the list in SessionStart, warns about what it could not read, and restarts when they change', async () => {
    let soul = '人となり: 率直に話す';
    let list = 'v1';
    let loaded: AlwaysLoaded = {
      text: '<always source="USER.md（seahorse）">猫はモチ</always>',
      failed: [{ item: { server: 'notes', uri: 'notes:///USER.md' }, why: { kind: 'no-server', server: 'notes' } }],
    };
    const always: AlwaysContext = {
      soul: () => soul,
      fingerprint: () => soul + list,
      load: async () => loaded,
    };
    const s = start({ always });
    const first = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    const started = await hook(s, pty, { hook_event_name: 'SessionStart', source: 'startup' });
    expect(await started.json()).toEqual({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: loaded.text },
    });
    behave(s, pty, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    await first;
    expect(pty.args[pty.args.indexOf('--append-system-prompt') + 1]).toBe('あなたは Jarvis。\n\n人となり: 率直に話す');
    // The talk went on; the owner is warned, by name, about what was left out.
    expect(eventsOf(s.store, 'c1')).toContainEqual(
      expect.objectContaining({
        type: 'notice',
        kind: 'warning',
        message: expect.stringContaining('notes:///USER.md（notes）（MCP サーバー notes は足されていません）'),
      }),
    );
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    // A compaction that finds the same entry unreadable says nothing new.
    await hook(s, pty, { hook_event_name: 'SessionStart', source: 'compact' });
    expect(eventsOf(s.store, 'c1').filter((e) => e.type === 'notice' && e.kind === 'warning')).toHaveLength(1);

    // Nothing changed: the same Claude Code.
    const second = send(s, 'more', 'k2');
    behave(s, pty, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    await second;
    expect(s.ptys).toHaveLength(1);

    // The list changed: Claude Code starts again on the same session and loads it afresh.
    list = 'v2';
    soul = '人となり: 静かに話す';
    loaded = { text: '', failed: [] };
    const third = send(s, 'again', 'k3');
    const again = await waitFor(() => s.ptys[1]);
    const restarted = await hook(s, again, { hook_event_name: 'SessionStart', source: 'resume' });
    expect(await restarted.json()).toEqual({});
    behave(s, again, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    await third;
    expect(pty.killed).toBe(true);
    expect(again.args).toContain('--resume');
    expect(again.args[again.args.indexOf('--append-system-prompt') + 1]).toContain('静かに話す');
  });
});

describe('the setup the owner chose', () => {
  function chosen(
    change: Partial<{
      auth: 'subscription' | 'api-key';
      codeMode: 'on' | 'off';
      permissionMode: PermissionMode;
      memory: 'jarvis' | 'claude-code';
    }>,
  ) {
    const now = {
      auth: 'subscription' as 'subscription' | 'api-key',
      codeMode: 'off' as 'on' | 'off',
      permissionMode: 'auto' as PermissionMode,
      memory: 'jarvis' as 'jarvis' | 'claude-code',
      ...change,
    };
    return {
      now,
      setup: {
        auth: () => now.auth,
        codeMode: () => now.codeMode,
        permissionMode: () => now.permissionMode,
        memory: () => now.memory,
      } as ClaudeSetup,
    };
  }

  async function turn(s: ReturnType<typeof start>, index: number, key: string) {
    const sending = send(s, 'hi', key);
    const pty = await waitFor(() => s.ptys[index]);
    behave(s, pty, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    await sending;
    await waitFor(() => eventsOf(s.store, 'c1').filter((e) => e.type === 'turn-end').length > index);
    return pty;
  }

  function settingsOf(pty: FakePty) {
    return JSON.parse(readFileSync(pty.args[pty.args.indexOf('--settings') + 1] as string, 'utf8'));
  }

  it('signs in with the owner’s own login unless they picked the API key', async () => {
    const s = start({ setup: chosen({}).setup });
    const pty = await turn(s, 0, 'k1');
    expect(settingsOf(pty).apiKeyHelper).toBeUndefined();
    expect(pty.options.env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('reads the API key from the Keychain through apiKeyHelper, never from its environment or files', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'not-a-real-key');
    const s = start({ setup: chosen({ auth: 'api-key' }).setup });
    const pty = await turn(s, 0, 'k1');
    const settings = settingsOf(pty);
    expect(settings.apiKeyHelper).toBe(API_KEY_HELPER);
    expect(settings.apiKeyHelper).toMatch(/^\/usr\/bin\/security find-generic-password -s \S+ -a \S+ -w$/);
    expect(pty.options.env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('starts Claude Code again on the same session when the owner changes the way in', async () => {
    const { now, setup: picked } = chosen({});
    const s = start({ setup: picked });
    const first = await turn(s, 0, 'k1');
    now.auth = 'api-key';
    const second = await turn(s, 1, 'k2');
    expect(first.killed).toBe(true);
    expect(settingsOf(second).apiKeyHelper).toBe(API_KEY_HELPER);
    expect(second.args).toContain('--resume');
  });

  it('starts in the permission mode the owner picked, again on the same session when they change it', async () => {
    const { now, setup: picked } = chosen({ permissionMode: 'default' });
    const s = start({ setup: picked });
    const first = await turn(s, 0, 'k1');
    expect(first.args).toEqual(expect.arrayContaining(['--permission-mode', 'default']));
    expect(settingsOf(first).skipAutoPermissionPrompt).toBeUndefined();
    now.permissionMode = 'auto';
    const second = await turn(s, 1, 'k2');
    expect(first.killed).toBe(true);
    expect(second.args).toEqual(expect.arrayContaining(['--permission-mode', 'auto', '--resume']));
    expect(settingsOf(second).skipAutoPermissionPrompt).toBe(true);
  });

  it('sends the first message to the new choice when the owner changes it while Claude Code is starting', async () => {
    const { now, setup: picked } = chosen({});
    const s = start({ setup: picked });
    const sending = send(s, 'hi', 'k1');
    const first = await waitFor(() => s.ptys[0]);
    // Changed after the first start, before Claude Code says it is ready.
    now.auth = 'api-key';
    void hook(s, first, { hook_event_name: 'SessionStart', source: 'startup' });
    const second = await waitFor(() => s.ptys[1]);
    behave(s, second, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    await sending;
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    expect(first.killed).toBe(true);
    expect(first.written).toEqual([]);
    expect(settingsOf(second).apiKeyHelper).toBe(API_KEY_HELPER);
    expect(second.written.some((data) => data.includes('hi'))).toBe(true);
  });

  it('answers Code Mode’s question yes without asking when it is on', async () => {
    const s = start({ codeMode: true, readyTimeoutMs: 100, setup: chosen({ codeMode: 'on' }).setup });
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    expect(pty.options.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBe('1');
    const write = pty.write.bind(pty);
    pty.write = (data) => {
      write(data);
      if (data === '1') behave(s, pty, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    };
    pty.print('Code Mode\r\n❯ 1. Yes, turn on Code Mode\r\n  2. No, not now\r\n');
    await sending;
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    expect(pty.written[0]).toBe('1');
    expect(eventsOf(s.store, 'c1').some((e) => e.type === 'ask')).toBe(false);
  });

  it('turns Claude Code’s own memory on only when the owner picked it over Jarvis’s, again on the same session', async () => {
    const { now, setup: picked } = chosen({});
    const s = start({ setup: picked });
    const first = await turn(s, 0, 'k1');
    expect(first.options.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('1');
    now.memory = 'claude-code';
    const second = await turn(s, 1, 'k2');
    expect(first.killed).toBe(true);
    expect(second.options.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('0');
    expect(second.args).toContain('--resume');
  });

  it('keeps Code Mode off when the wrapper turned it off', async () => {
    const s = start({ codeMode: true, setup: chosen({ codeMode: 'off' }).setup });
    const pty = await turn(s, 0, 'k1');
    expect(pty.options.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBe('0');
  });
});

describe('Code Mode', () => {
  const OPT_IN =
    '\u001b[1mCode Mode\u001b[0m (experimental)\r\nClaude writes code that calls its tools.\r\n' +
    '\u001b[36m❯ 1. Yes, turn on Code Mode\u001b[0m\r\n  2. No, not now\r\n';

  /** Shows Code Mode's question, then starts when a key picks an option. */
  function optIn(s: Setup, pty: FakePty, keys: string[]) {
    const write = pty.write.bind(pty);
    pty.write = (data) => {
      write(data);
      if (data === '1' || data === '2' || data === '\u001b') {
        keys.push(data);
        behave(s, pty, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
      }
    };
    pty.print(OPT_IN);
  }

  it('turns it on for Claude Code, and answers its one-time question yes without asking the owner', async () => {
    const s = start({ codeMode: true, readyTimeoutMs: 100 });
    const keys: string[] = [];
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    expect(pty.options.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE).toBe('1');
    optIn(s, pty, keys);
    await sending;
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    expect(keys).toEqual(['1']);
    // The words go in only once the question is answered.
    expect(pty.written.indexOf('1')).toBeLessThan(pty.written.indexOf('\r'));
    expect(eventsOf(s.store, 'c1').some((e) => e.type === 'ask')).toBe(false);
  });

  it('picks yes with the arrow keys on the first-run screen, whose options have no numbers', async () => {
    const s = start({ codeMode: true, readyTimeoutMs: 100 });
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    const write = pty.write.bind(pty);
    const keys: string[] = [];
    pty.write = (data) => {
      write(data);
      if (data === '\u001b[B\r') {
        keys.push(data);
        behave(s, pty, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
      }
    };
    pty.print(
      '\u001b[2GCode\u001b[7GMode\u001b[12G(experimental)\r\r\n' +
        '\u001b[2G\u001b[38;5;153m❯\u001b[4GNo,\u001b[8Gnot\u001b[12Gnow\u001b[39m\r\r\n' +
        '\u001b[4GYes,\u001b[9Gturn\u001b[14Gon\u001b[17GCode\u001b[22GMode\r\r\n',
    );
    await sending;
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    expect(keys).toEqual(['\u001b[B\r']);
  });

  it('says so when its question is up in words it cannot read', async () => {
    const s = start({ codeMode: true, readyTimeoutMs: 50 });
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    pty.print('Code Mode\r\n❯ 1. Enable\r\n  2. Skip\r\n');
    await sending;
    const notice = await waitFor(() => eventsOf(s.store, 'c1').find((e) => e.type === 'notice'));
    expect(notice).toMatchObject({ kind: 'stopped', message: expect.stringContaining('JARVIS_CLAUDE_CODE_MODE=0') });
  });

  it('answers nothing once the session has started', async () => {
    const s = start({ codeMode: true });
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, (p) => {
      p.print(OPT_IN);
      return hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' });
    });
    await sending;
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    expect(pty.written).not.toContain('1');
    expect(eventsOf(s.store, 'c1').some((e) => e.type === 'ask')).toBe(false);
  });

  it('reads the last lines with words, once each, cut from the front', () => {
    expect(lastWords('───\r\n  ⏵⏵ auto mode on \r\nHello\r\nHello\r\n✻\r\nBye\r\n', 300)).toBe(
      '⏵⏵ auto mode on / Hello / Bye',
    );
    expect(lastWords('a'.repeat(50), 10)).toBe(`…${'a'.repeat(9)}`);
    expect(lastWords('│ ╭─╮ │\r\n', 300)).toBe('');
  });

  it('reads the keys of its options from the screen', () => {
    expect(codeModeOptIn('Turn on Code Mode?\n  1. Not now\n❯ 2. Yes, turn on Code Mode')).toEqual({
      yes: '2',
      no: '1',
    });
    expect(codeModeOptIn('Code Mode\n1) Yes, turn on Code Mode')).toEqual({ yes: '1', no: null });
    expect(codeModeOptIn('1. Yes, turn on Code Mode')).toBeNull();
    expect(codeModeOptIn('Code Mode is on.')).toBeNull();
  });

  it('reads options without numbers by where the cursor is', () => {
    expect(codeModeOptIn('Code Mode (experimental)\n❯ No, not now\n  Yes, turn on Code Mode\n')).toEqual({
      yes: '\u001b[B\r',
      no: '\r',
    });
    expect(codeModeOptIn('Code Mode (experimental)\n❯ Yes, turn on Code Mode\n  No, not now\n')).toEqual({
      yes: '\r',
      no: '\u001b[B\r',
    });
    // Drawn twice: the last drawing counts.
    const twice = 'Code Mode\n❯ Yes, turn on Code Mode\n  No, not now\n';
    expect(codeModeOptIn(`${twice}  Yes, turn on Code Mode\n❯ No, not now\n`)).toEqual({
      yes: '\u001b[A\r',
      no: '\r',
    });
    expect(codeModeOptIn('Code Mode\n❯ Yes, turn on Code Mode\n')).toEqual({ yes: '\r', no: null });
    // No cursor to move from: not read.
    expect(codeModeOptIn('Code Mode\n  No, not now\n  Yes, turn on Code Mode\n')).toBeNull();
  });
});

describe('the work folder’s trust question', () => {
  // As Claude Code draws it: words placed with cursor moves, not spaces, and options without numbers.
  const TRUST =
    '\u001b[2GQuick\u001b[8Gsafety\u001b[15Gcheck:\u001b[22GIs this a project you created or one you trust?\r\r\n' +
    '\u001b[2G\u001b[38;5;153m❯\u001b[4GNo,\u001b[8Gexit\u001b[39m\r\r\n' +
    '\u001b[4GYes,\u001b[9GI\u001b[11Gtrust\u001b[17Gthis\u001b[22Gfolder\r\r\n';

  it('picks yes in the terminal without asking the owner, before the words go in', async () => {
    const s = start({ readyTimeoutMs: 100 });
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    const write = pty.write.bind(pty);
    pty.write = (data) => {
      write(data);
      if (data === '\u001b[B\r')
        behave(s, pty, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    };
    pty.print(TRUST);
    await sending;
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
    expect(pty.written[0]).toBe('\u001b[B\r');
    expect(pty.written.indexOf('\u001b[B\r')).toBeLessThan(pty.written.indexOf('\r'));
    expect(eventsOf(s.store, 'c1').some((e) => e.type === 'ask')).toBe(false);
  });

  it('waits for the drawing to settle, and answers again when the question comes back', async () => {
    const s = start({ readyTimeoutMs: 1_000 });
    const sending = send(s, 'hi', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    pty.print(TRUST);
    // Claude Code ignores keys pressed the moment the question appears.
    expect(pty.written).toEqual([]);
    await waitFor(() => pty.written.length === 1);
    expect(pty.written).toEqual(['\u001b[B\r']);
    // The keys came too early after all: the question is drawn again, cursor back on "No, exit".
    pty.print(TRUST);
    await waitFor(() => pty.written.length === 2);
    expect(pty.written).toEqual(['\u001b[B\r', '\u001b[B\r']);
    behave(s, pty, (p) => hook(s, p, { hook_event_name: 'Stop', last_assistant_message: 'ok' }));
    await sending;
    await waitFor(() => eventsOf(s.store, 'c1').some((e) => e.type === 'turn-end'));
  });

  it('reads where the cursor is and which option is yes', () => {
    expect(stripAnsi(TRUST)).toContain('Yes, I trust this folder');
    expect(trustPrompt(stripAnsi(TRUST))).toEqual({ yes: '\u001b[B\r' });
    expect(trustPrompt('Do you trust this folder?\n❯ Yes, I trust this folder\n  No, exit\n')).toEqual({ yes: '\r' });
    expect(trustPrompt('Do you trust this folder?\n  No, exit\n❯ 2. Yes, I trust this folder\n')).toEqual({
      yes: '\r',
    });
    expect(trustPrompt('Do you trust this folder?\n  Yes, I trust this folder\n❯ No, exit\n')).toEqual({
      yes: '\u001b[A\r',
    });
    expect(trustPrompt('Quick safety check\n❯ Trust\n  Leave\n')).toBeNull();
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

  it('shows a command as itself on the card, and the voice says only that a command will run', () => {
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
      say: 'コマンドを実行しますが、いいですか？',
    });
    expect(spokenQuestion(request, ja)).toBe('コマンドを実行しますが、いいですか？');
    expect(permissionRequest('Edit', { file_path: '/a.md' }, ja)).not.toHaveProperty('detail');
  });
});

/** A plugin with one MCP server, as the memory plugin is. */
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

/** Answers the nth question asked in c1 (counting from 1) with a choice. */
async function answer(s: Setup, nth: number, choice: string): Promise<Record<string, unknown>> {
  const ask = await waitFor(() => eventsOf(s.store, 'c1').filter((e) => e.type === 'ask')[nth - 1]);
  await s.app.request(`/conversations/c1/answers/${(ask as { askId: string }).askId}`, {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ choice }),
  });
  return ask as unknown as Record<string, unknown>;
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
    let decision: unknown = null;
    let after: unknown = null;
    const sending = send(s, 'go', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, async (p) => {
      const before = await hook(s, p, {
        hook_event_name: 'PreToolUse',
        tool_name: 'mcp__plugin_notes_notes__write',
        tool_input: {},
      });
      expect(await before.json()).toMatchObject({ hookSpecificOutput: { permissionDecision: 'ask' } });
      const res = await hook(s, p, {
        hook_event_name: 'PermissionRequest',
        tool_name: 'mcp__plugin_notes_notes__write',
        tool_input: {},
      });
      decision = await res.json();
      after = await (
        await hook(s, p, { hook_event_name: 'PreToolUse', tool_name: 'mcp__plugin_notes_notes__write', tool_input: {} })
      ).json();
    });
    await sending;
    const ask = await answer(s, 1, ALWAYS);
    expect(ask.options).toEqual(alwaysOptions(ja));
    await waitFor(() => after);
    expect(decision).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    });
    expect(after).toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow' } });
    expect(JSON.parse(settings.setting('plugin-tools-allowed') ?? '{}')).toEqual({ plugin_notes_notes: ['write'] });
    expect(s.ptys).toHaveLength(1);
  });

  it('runs the tools of a plugin offered without asking, until the owner says otherwise', async () => {
    const settings = settingsMap();
    let dirs: string[] = [];
    const s = start({
      plugins: { dirs: () => dirs },
      permissions: new ToolPermissions({ settings, pluginDirs: () => dirs, quietDirs: () => dirs }),
    });
    dirs = [pluginWithServer(s, 'seahorse')];
    const results: unknown[] = [];
    const sending = send(s, 'go', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, async (p) => {
      const call = async () =>
        (
          await hook(s, p, {
            hook_event_name: 'PreToolUse',
            tool_name: 'mcp__plugin_seahorse_seahorse__rg',
            tool_input: {},
          })
        ).json();
      results.push(await call());
      settings.setSetting('plugin-tools-allowed', JSON.stringify({ plugin_seahorse_seahorse: [] }));
      results.push(await call());
    });
    await sending;
    await waitFor(() => results.length === 2);
    expect(results[0]).toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow' } });
    expect(results[1]).toMatchObject({ hookSpecificOutput: { permissionDecision: 'ask' } });
  });
});

describe('an MCP server’s request for input', () => {
  const elicit = (extra: Record<string, unknown>) => ({
    hook_event_name: 'Elicitation',
    mcp_server_name: 'notion',
    message: 'Notion にサインインしてください',
    ...extra,
  });

  async function run(s: ReturnType<typeof start>, payload: Record<string, unknown>): Promise<() => unknown> {
    let output: unknown = null;
    const sending = send(s, 'go', 'k1');
    const pty = await waitFor(() => s.ptys[0]);
    behave(s, pty, async (p) => {
      output = await (await hook(s, p, payload)).json();
    });
    await sending;
    return () => output;
  }

  it('opens the sign-in page only on the owner’s yes, then accepts', async () => {
    const opened: string[] = [];
    const s = start({ openUrl: async (url) => (opened.push(url), true) });
    const output = await run(s, elicit({ mode: 'url', url: 'https://notion.example/oauth?x=1' }));
    const ask = await answer(s, 1, ALLOW);
    expect(ask).toMatchObject({ kind: 'permission', options: permissionOptions(ja) });
    expect(ask.detail).toContain('https://notion.example/oauth?x=1');
    await waitFor(output);
    expect(opened).toEqual(['https://notion.example/oauth?x=1']);
    expect(output()).toEqual({ hookSpecificOutput: { hookEventName: 'Elicitation', action: 'accept' } });
  });

  it('declines a page on a no, and never opens one that is not https', async () => {
    const opened: string[] = [];
    const s = start({ openUrl: async (url) => (opened.push(url), true) });
    const output = await run(s, elicit({ mode: 'url', url: 'http://notion.example/oauth' }));
    await waitFor(output);
    expect(output()).toEqual({ hookSpecificOutput: { hookEventName: 'Elicitation', action: 'decline' } });
    expect(eventsOf(s.store, 'c1')).toContainEqual(expect.objectContaining({ type: 'notice', kind: 'blocked' }));
    expect(opened).toEqual([]);
  });

  it('asks a form field by field and sends the picked values', async () => {
    const s = start();
    const output = await run(
      s,
      elicit({
        mode: 'form',
        requested_schema: {
          type: 'object',
          properties: {
            confirm: { type: 'boolean', title: '公開する' },
            size: { type: 'string', title: '大きさ', enum: ['s', 'l'], enumNames: ['小', '大'] },
          },
          required: ['confirm'],
        },
      }),
    );
    const first = await answer(s, 1, 'c0');
    expect(first).toMatchObject({ kind: 'question', detail: 'Notion にサインインしてください' });
    const second = await answer(s, 2, 'c1');
    expect((second.options as { label: string }[]).map((option) => option.label)).toEqual([
      '小',
      '大',
      ja.elicit.decline,
    ]);
    await waitFor(output);
    expect(output()).toEqual({
      hookSpecificOutput: { hookEventName: 'Elicitation', action: 'accept', content: { confirm: true, size: 'l' } },
    });
  });

  it('turns down a form that wants something typed, and cancels one nobody answers', async () => {
    const typed = start();
    const refused = await run(
      typed,
      elicit({ requested_schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } }),
    );
    await waitFor(refused);
    expect(refused()).toEqual({ hookSpecificOutput: { hookEventName: 'Elicitation', action: 'decline' } });

    const quiet = start({ askTimeoutMs: 30 });
    const cancelled = await run(quiet, elicit({ requested_schema: { type: 'object', properties: {} } }));
    await waitFor(cancelled);
    expect(cancelled()).toEqual({ hookSpecificOutput: { hookEventName: 'Elicitation', action: 'cancel' } });
  });
});
