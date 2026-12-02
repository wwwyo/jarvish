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

function signIn(options: { signedIn?: () => boolean; missing?: boolean; configDir?: string } = {}) {
  const ptys: FakePty[] = [];
  const runs: { args: string[]; env: Record<string, string> }[] = [];
  const run: Run = async (_file, args, env) => {
    runs.push({ args, env });
    if (options.missing) return { stdout: '', missing: true };
    return { stdout: JSON.stringify({ loggedIn: options.signedIn?.() ?? false }), missing: false };
  };
  const it = new ClaudeSignIn({
    claudeBin: 'claude',
    configDir: options.configDir,
    workDir: '/tmp/jarvis-work',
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
});

describe('signing Claude Code in', () => {
  it('reads whether Claude Code is signed in, with the owner’s own login', async () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', undefined);
    vi.stubEnv('ANTHROPIC_API_KEY', 'not-a-real-key');
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'not-a-real-token');
    const { it: s, runs } = signIn({ signedIn: () => true });
    expect(await s.status()).toEqual({ state: 'signed-in' });
    expect(runs[0]?.args).toEqual(['auth', 'status', '--json']);
    expect(runs[0]?.env.CLAUDE_CONFIG_DIR).toBeUndefined();
    expect(runs[0]?.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(runs[0]?.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });

  it('signs in Jarvis’s own folder when it has one', () => {
    expect(signInEnv('/data/claude').CLAUDE_CONFIG_DIR).toBe('/data/claude');
  });

  it('says when Claude Code is not installed', async () => {
    expect(await signIn({ missing: true }).it.status()).toEqual({ state: 'not-installed' });
  });

  it('runs `claude auth login`, shows its link, takes a pasted code, and ends signed in', async () => {
    let signedIn = false;
    const { it: s, ptys } = signIn({ signedIn: () => signedIn });
    expect(await s.start()).toEqual({ state: 'waiting', url: null });
    const pty = ptys[0] as FakePty;
    expect(pty.args).toEqual(['auth', 'login', '--claudeai']);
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
