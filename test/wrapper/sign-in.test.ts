import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Pty, PtyOptions } from '../../wrapper/claude-code/pty.ts';
import { ClaudeSignIn, type Run, signInEnv } from '../../wrapper/claude-code/sign-in.ts';
import { CLIENT_TOKEN, clientHeaders, FakeHarness, HOST, type Setup, setup } from './helpers.ts';

/** Stands in for the terminal running `claude auth login`. */
class FakePty implements Pty {
  written: string[] = [];
  killed = false;
  #data: ((data: string) => void)[] = [];
  #exit: ((exit: { exitCode: number }) => void)[] = [];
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

const LINK = 'https://claude.com/cai/oauth/authorize?code=true&client_id=x';

const folders: string[] = [];

function signIn(
  options: {
    signedIn?: () => boolean;
    authMethod?: string;
    missing?: boolean;
    workDir?: string;
    /** Holds each `auth status` until the test lets it answer. */
    gate?: () => Promise<void>;
  } = {},
) {
  const ptys: FakePty[] = [];
  const runs: { args: string[]; env: Record<string, string>; cwd: string }[] = [];
  const run: Run = async (_file, args, env, cwd) => {
    runs.push({ args, env, cwd });
    await options.gate?.();
    if (options.missing) return { stdout: '', missing: true };
    const loggedIn = options.signedIn?.() ?? false;
    const authMethod = loggedIn ? (options.authMethod ?? 'claude.ai') : 'none';
    return { stdout: JSON.stringify({ loggedIn, authMethod }), missing: false };
  };
  const workDir = options.workDir ?? mkdtempSync(join(tmpdir(), 'jarvis-sign-in-'));
  folders.push(workDir);
  const it = new ClaudeSignIn({
    claudeBin: 'claude',
    workDir,
    run,
    spawn: (_file, args, ptyOptions) => {
      const pty = new FakePty(args, ptyOptions);
      ptys.push(pty);
      return pty;
    },
    loginTimeoutMs: 1_000,
  });
  return { it, ptys, runs };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe('signing Claude Code in', () => {
  it('reads whether Claude Code is signed in, with the owner’s own login', async () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
    vi.stubEnv('ANTHROPIC_API_KEY', 'not-a-real-key');
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'not-a-real-token');
    const { it: s, runs } = signIn({ signedIn: () => true });
    expect(await s.status()).toEqual({ state: 'signed-in' });
    // The same settings as the conversation, so a key helper in the owner's own settings does not answer.
    expect(runs[0]?.args).toEqual(['--setting-sources', 'project', 'auth', 'status', '--json']);
    expect(runs[0]?.env.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(runs[0]?.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(runs[0]?.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });

  it('counts only a Claude subscription as signed in', async () => {
    expect(await signIn({ signedIn: () => true, authMethod: 'api_key' }).it.status()).toEqual({
      state: 'signed-out',
    });
    expect(await signIn({ signedIn: () => true, authMethod: 'api_key_helper' }).it.status()).toEqual({
      state: 'signed-out',
    });
  });

  it('makes the work folder before `claude auth login` runs there', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'jarvis-sign-in-'));
    folders.push(parent);
    const workDir = join(parent, 'work');
    const { it: s, ptys, runs } = signIn({ workDir });
    await s.start();
    expect(existsSync(workDir)).toBe(true);
    expect(ptys[0]?.options.cwd).toBe(workDir);
    // `auth status` reads the work folder's project settings too, as the conversation does.
    expect(runs[0]?.cwd).toBe(workDir);
  });

  it('starts no sign-in once the wrapper has closed while it looked', async () => {
    const waiting: (() => void)[] = [];
    const { it: s, ptys } = signIn({ gate: () => new Promise((resolve) => waiting.push(resolve)) });
    const started = s.start();
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    s.close();
    waiting[0]?.();
    expect(await started).toEqual({ state: 'signed-out' });
    expect(ptys).toHaveLength(0);
  });

  it('keeps one sign-in when two starts look at the same time', async () => {
    const waiting: (() => void)[] = [];
    const { it: s, ptys } = signIn({ gate: () => new Promise((resolve) => waiting.push(resolve)) });
    const first = s.start();
    const second = s.start();
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    for (const resolve of waiting.splice(0)) resolve();
    expect(await first).toEqual({ state: 'waiting', url: null });
    expect(await second).toEqual({ state: 'waiting', url: null });
    expect(ptys).toHaveLength(1);
  });

  it('signs in where the owner’s own login is, when their shell names the folder', () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/Users/owner/.claude-work');
    expect(signInEnv().CLAUDE_CONFIG_DIR).toBe('/Users/owner/.claude-work');
  });

  it('says when Claude Code is not installed', async () => {
    expect(await signIn({ missing: true }).it.status()).toEqual({ state: 'not-installed' });
  });

  it('runs `claude auth login`, shows its link, takes a pasted code, and ends signed in', async () => {
    let signedIn = false;
    const { it: s, ptys } = signIn({ signedIn: () => signedIn });
    expect(await s.start()).toEqual({ state: 'waiting', url: null });
    const pty = ptys[0] as FakePty;
    expect(pty.args).toEqual(['--setting-sources', 'project', 'auth', 'login', '--claudeai']);
    pty.print(`\u001b[2GVisit:\u001b[9G${LINK}\r\n`);
    expect(await s.status()).toEqual({ state: 'waiting', url: LINK });
    // A second press keeps the sign-in that is running.
    await s.start();
    expect(ptys).toHaveLength(1);

    expect(s.code('  abc-123#xyz  ')).toBe(true);
    expect(pty.written).toEqual(['abc-123#xyz\r']);
    expect(s.code('a\u001b[Bb')).toBe(false);

    signedIn = true;
    pty.exit(0);
    expect(await s.status()).toEqual({ state: 'signed-in' });
    expect(s.code('abc')).toBe(false);
  });

  it('says when the sign-in failed, and lets it start again', async () => {
    const { it: s, ptys } = signIn();
    await s.start();
    ptys[0]?.exit(1);
    expect(await s.status()).toMatchObject({ state: 'failed' });
    await s.start();
    expect(ptys).toHaveLength(2);
  });

  it('forgets a failed sign-in once the owner is signed in another way', async () => {
    let signedIn = false;
    const { it: s, ptys } = signIn({ signedIn: () => signedIn });
    await s.start();
    ptys[0]?.exit(1);
    expect(await s.status()).toMatchObject({ state: 'failed' });
    // Signed in with their own `claude` in a terminal.
    signedIn = true;
    expect(await s.status()).toEqual({ state: 'signed-in' });
    signedIn = false;
    expect(await s.status()).toEqual({ state: 'signed-out' });
  });

  it('gives up a sign-in that never ends', async () => {
    vi.useFakeTimers();
    const { it: s, ptys } = signIn();
    await s.start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(ptys[0]?.killed).toBe(true);
    expect(await s.status()).toMatchObject({ state: 'failed' });
  });
});

describe('the app’s sign-in routes', () => {
  let current: Setup | null = null;
  afterEach(async () => {
    await current?.cleanup();
    current = null;
  });

  it('need the install token, and answer where the sign-in stands', async () => {
    const { it: s } = signIn({ signedIn: () => true });
    current = setup(new FakeHarness(), { signIn: s });
    const app = current.app;
    expect((await app.request('/claude/sign-in', { headers: { host: HOST } })).status).toBe(401);
    expect(
      (await app.request('/claude/sign-in', { headers: { host: HOST, authorization: `Bearer ${CLIENT_TOKEN}x` } }))
        .status,
    ).toBe(401);
    const response = await app.request('/claude/sign-in', { headers: clientHeaders() });
    expect(await response.json()).toEqual({ state: 'signed-in' });
  });

  it('start a sign-in and pass on a code', async () => {
    const { it: s, ptys } = signIn();
    current = setup(new FakeHarness(), { signIn: s });
    const app = current.app;
    const started = await app.request('/claude/sign-in', { method: 'POST', headers: clientHeaders() });
    expect(await started.json()).toEqual({ state: 'waiting', url: null });
    const code = (body: unknown) =>
      app.request('/claude/sign-in/code', { method: 'POST', headers: clientHeaders(), body: JSON.stringify(body) });
    expect((await code({ code: 'abc' })).status).toBe(204);
    expect(ptys[0]?.written).toEqual(['abc\r']);
    expect((await code({ code: 'a b' })).status).toBe(409);
    expect((await code({})).status).toBe(400);
  });

  it('are not there for a harness that does not sign in', async () => {
    current = setup(new FakeHarness());
    expect((await current.app.request('/claude/sign-in', { headers: clientHeaders() })).status).toBe(404);
  });
});
