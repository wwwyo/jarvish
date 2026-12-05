import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';

import type { Language } from '../../src/language.ts';
import type { SignInState } from '../events.ts';
import { passesToServer } from '../extensions.ts';
import { wordsFor } from '../words/index.ts';
import { type Pty, type SpawnPty, spawnPty } from './pty.ts';
import { Screen } from './screen.ts';

export interface RunResult {
  stdout: string;
  missing: boolean;
}

export type Run = (file: string, args: string[], env: Record<string, string>, cwd: string) => Promise<RunResult>;

export interface SignInOptions {
  claudeBin: string;
  workDir: string;
  spawn?: SpawnPty;
  run?: Run;
  loginTimeoutMs?: number;
  language?: () => Language;
}

const LOGIN_TIMEOUT_MS = 10 * 60_000;
export const AUTH_SETTINGS = ['--setting-sources', 'project'];
const CODE = /^[\w.~#=+/-]{1,512}$/;

export class ClaudeSignIn {
  readonly #options: SignInOptions;
  #login: Pty | null = null;
  #screen = new Screen();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #failed: 'signInFailed' | 'signInTimedOut' | null = null;
  #closed = false;

  constructor(options: SignInOptions) {
    this.#options = options;
  }

  async status(): Promise<SignInState> {
    if (this.#login) return this.#waiting();
    const now = await this.#check();
    if (this.#login) return this.#waiting();
    if (now.state === 'signed-in') this.#failed = null;
    if (this.#failed && now.state === 'signed-out')
      return { state: 'failed', message: this.#words().notice[this.#failed] };
    return now;
  }

  async start(): Promise<SignInState> {
    const now = await this.status();
    if (now.state === 'signed-in' || now.state === 'not-installed') return now;
    if (this.#closed) return now;
    if (this.#login) return this.#waiting();
    this.#failed = null;
    this.#screen = new Screen();
    mkdirSync(this.#options.workDir, { recursive: true });
    const pty = (this.#options.spawn ?? spawnPty)(
      this.#options.claudeBin,
      [...AUTH_SETTINGS, 'auth', 'login', '--claudeai'],
      {
        cwd: this.#options.workDir,
        env: { ...signInEnv(), TERM: 'xterm-256color' },
        // oxlint-disable-next-line jarvish/no-comments
        // Wide, so the sign-in link is printed on one line.
        cols: 400,
        rows: 50,
      },
    );
    this.#login = pty;
    pty.onData((data) => {
      if (this.#login === pty) this.#screen.append(data);
    });
    pty.onExit(({ exitCode }) => {
      if (this.#login !== pty) return;
      this.#stop();
      if (exitCode !== 0) this.#failed = 'signInFailed';
    });
    this.#timer = setTimeout(() => {
      if (this.#login !== pty) return;
      this.#stop();
      pty.kill();
      this.#failed = 'signInTimedOut';
    }, this.#options.loginTimeoutMs ?? LOGIN_TIMEOUT_MS);
    return { state: 'waiting', url: null };
  }

  code(code: string): boolean {
    const value = code.trim();
    if (!this.#login || !CODE.test(value)) return false;
    this.#login.write(`${value}\r`);
    return true;
  }

  async #check(): Promise<SignInState> {
    const run = this.#options.run ?? runFile;
    mkdirSync(this.#options.workDir, { recursive: true });
    const result = await run(
      this.#options.claudeBin,
      [...AUTH_SETTINGS, 'auth', 'status', '--json'],
      signInEnv(),
      this.#options.workDir,
    );
    if (result.missing) return { state: 'not-installed' };
    try {
      const status = JSON.parse(result.stdout) as { loggedIn?: unknown; authMethod?: unknown };
      return status.loggedIn === true && status.authMethod === 'claude.ai'
        ? { state: 'signed-in' }
        : { state: 'signed-out' };
    } catch {
      return { state: 'failed', message: this.#words().notice.signInUnknown };
    }
  }

  #words() {
    return wordsFor(this.#options.language?.() ?? 'en');
  }

  #waiting(): SignInState {
    return { state: 'waiting', url: this.#screen.signInUrl() };
  }

  close(): void {
    this.#closed = true;
    const pty = this.#login;
    this.#stop();
    pty?.kill();
  }

  #stop(): void {
    clearTimeout(this.#timer);
    this.#login = null;
  }
}

export function signInEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && passesToServer(key) && !key.endsWith('_API_KEY')) env[key] = value;
  }
  return env;
}

const runFile: Run = (file, args, env, cwd) =>
  new Promise((resolve) => {
    execFile(file, args, { env, cwd, timeout: 15_000, maxBuffer: 64 * 1024 }, (error, stdout) => {
      const missing = (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
      // oxlint-disable-next-line jarvish/no-comments
      // `auth status` ends with a failure code when signed out, and still prints its answer.
      resolve({ stdout: String(stdout ?? ''), missing });
    });
  });
