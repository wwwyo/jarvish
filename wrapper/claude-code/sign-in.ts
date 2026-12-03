// Signing Jarvis's Claude Code in, from the app: whether it is signed in (`claude auth status`), and if not,
// `claude auth login` in a terminal nobody sees, whose sign-in link the app opens in the browser. Jarvis uses
// the owner's own Claude Code login, so this is the same sign-in as the owner's own `claude`; an owner already
// signed in there never sees it.
import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';

import type { Language } from '../../src/language.ts';
import type { SignInState } from '../events.ts';
import { passesToServer } from '../extensions.ts';
import { wordsFor } from '../words/index.ts';
import { type Pty, type SpawnPty, spawnPty } from './pty.ts';
import { Screen } from './screen.ts';

/** What a command printed and how it ended; `missing` when the command itself was not found. */
export interface RunResult {
  stdout: string;
  missing: boolean;
}

export type Run = (file: string, args: string[], env: Record<string, string>, cwd: string) => Promise<RunResult>;

export interface SignInOptions {
  claudeBin: string;
  /** Where `claude auth login` runs. */
  workDir: string;
  spawn?: SpawnPty;
  run?: Run;
  /** How long a sign-in may wait for the browser before it is given up. */
  loginTimeoutMs?: number;
  /** The language the owner picked, for what a failed sign-in says (English when not given). */
  language?: () => Language;
}

const LOGIN_TIMEOUT_MS = 10 * 60_000;
/**
 * The settings Jarvis's Claude Code reads (`--setting-sources project`, in the work folder), so `auth` sees the
 * same way in as the conversation does. Without it, a key helper in the owner's own settings would answer for
 * the subscription, though the conversation never reads it.
 */
export const AUTH_SETTINGS = ['--setting-sources', 'project'];
/** A code the browser shows for pasting back: letters, digits and a few separators, never control characters. */
const CODE = /^[\w.~#=+/-]{1,512}$/;

export class ClaudeSignIn {
  readonly #options: SignInOptions;
  #login: Pty | null = null;
  #screen = new Screen();
  #timer: ReturnType<typeof setTimeout> | undefined;
  /** Why the last sign-in failed, said in the owner's language when it is read. */
  #failed: 'signInFailed' | 'signInTimedOut' | null = null;
  #closed = false;

  constructor(options: SignInOptions) {
    this.#options = options;
  }

  async status(): Promise<SignInState> {
    if (this.#login) return this.#waiting();
    const now = await this.#check();
    // A sign-in that ended while this looked (a second request started one) is where things stand.
    if (this.#login) return this.#waiting();
    if (now.state === 'signed-in') this.#failed = null;
    // A failed sign-in stays said until the owner is signed in, here or with their own `claude`.
    if (this.#failed && now.state === 'signed-out')
      return { state: 'failed', message: this.#words().notice[this.#failed] };
    return now;
  }

  /** Starts `claude auth login` (once; a running one is kept) and answers where it stands. */
  async start(): Promise<SignInState> {
    const now = await this.status();
    if (now.state === 'signed-in' || now.state === 'not-installed') return now;
    // The wrapper shut down while this looked: start nothing that would outlive it.
    if (this.#closed) return now;
    // Another request started a sign-in while this one looked: keep that one.
    if (this.#login) return this.#waiting();
    this.#failed = null;
    this.#screen = new Screen();
    // `claude auth login` runs in the work folder, which a first start may not have made yet.
    mkdirSync(this.#options.workDir, { recursive: true });
    const pty = (this.#options.spawn ?? spawnPty)(
      this.#options.claudeBin,
      [...AUTH_SETTINGS, 'auth', 'login', '--claudeai'],
      {
        cwd: this.#options.workDir,
        env: { ...signInEnv(), TERM: 'xterm-256color' },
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

  /** Types the code the browser shows into the running sign-in. False when none is running or it is no code. */
  code(code: string): boolean {
    const value = code.trim();
    if (!this.#login || !CODE.test(value)) return false;
    this.#login.write(`${value}\r`);
    return true;
  }

  /**
   * Whether Claude Code is signed in to a Claude subscription. Any other way in (a Console API key, a key
   * helper, a cloud provider) is not the owner's subscription, so it counts as signed out.
   */
  async #check(): Promise<SignInState> {
    const run = this.#options.run ?? runFile;
    // Run in the work folder, whose project settings are the ones the conversation reads.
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

/**
 * The wrapper's environment less what would change whose account Claude Code signs in to (API keys, sign-in
 * tokens) and the wrapper's own variables. CLAUDE_CONFIG_DIR, when the owner's shell sets one, is kept: it is
 * where their own login is.
 */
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
      // `auth status` ends with a failure code when signed out, and still prints its answer.
      resolve({ stdout: String(stdout ?? ''), missing });
    });
  });
