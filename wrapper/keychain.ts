// The owner's Anthropic API key, kept only in the macOS Keychain on their Mac: never in the repository, the
// wrapper's files, its settings, its logs or Claude Code's settings. The wrapper only ever writes the key once
// (handing it to `security` on its standard input, never on a command line) and asks whether one is kept; it
// never reads the key back. Claude Code reads it itself, through its `apiKeyHelper` setting, which runs the
// `security` command below, and only while the owner has picked the API key as Jarvis's way in.
import { execFile, spawn } from 'node:child_process';

/** Where the key is kept in the login keychain. */
export const KEYCHAIN_SERVICE = 'jarvish.anthropic-api-key';
export const KEYCHAIN_ACCOUNT = 'anthropic';
const SECURITY = '/usr/bin/security';

/**
 * What an Anthropic API key looks like. Checked before it is kept, so nothing else (a password pasted by mistake,
 * spaces that `security -i` would split on) reaches the keychain.
 */
const API_KEY = /^sk-ant-[A-Za-z0-9_-]{20,300}$/;

export function isApiKey(value: string): boolean {
  return API_KEY.test(value);
}

/** Runs `security` with these arguments and this standard input; resolves with its exit code only. */
export type RunSecurity = (args: readonly string[], input?: string) => Promise<number>;

export interface KeychainOptions {
  /** False off macOS, where there is no Keychain to keep the key in. */
  available?: boolean;
  run?: RunSecurity;
}

export class Keychain {
  readonly available: boolean;
  readonly #run: RunSecurity;

  constructor(options: KeychainOptions = {}) {
    this.available = options.available ?? process.platform === 'darwin';
    this.#run = options.run ?? runSecurity;
  }

  /** Whether a key is kept. Asks for the item without its secret (no `-w`). */
  async stored(): Promise<boolean> {
    if (!this.available) return false;
    return (await this.#run(['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT])) === 0;
  }

  /**
   * Keeps the key (replacing one kept before). The key goes to `security -i` on its standard input, so it is
   * never on a command line other processes can read. False when it is no API key or the keychain refused it.
   */
  async save(key: string): Promise<boolean> {
    const value = key.trim();
    if (!this.available || !isApiKey(value)) return false;
    const command = `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -w ${value}\n`;
    if ((await this.#run(['-i'], command)) !== 0) return false;
    // `security -i` ends well even when a command inside failed, so look for the item.
    return this.stored();
  }

  /** Lets the key go. True when none is kept afterwards. */
  async remove(): Promise<boolean> {
    if (!this.available) return true;
    await this.#run(['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT]);
    return !(await this.stored());
  }
}

/** The command Claude Code runs (its `apiKeyHelper`) to read the key: it prints the key to Claude Code only. */
export const API_KEY_HELPER = `${SECURITY} find-generic-password -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -w`;

/** Nothing `security` prints is kept or logged: it could hold an item's details. */
const runSecurity: RunSecurity = (args, input) =>
  new Promise((resolve) => {
    if (input === undefined) {
      execFile(SECURITY, [...args], { timeout: 15_000 }, (error) => resolve(error ? 1 : 0));
      return;
    }
    const child = spawn(SECURITY, [...args], { stdio: ['pipe', 'ignore', 'ignore'] });
    const timer = setTimeout(() => child.kill(), 15_000);
    child.on('error', () => {
      clearTimeout(timer);
      resolve(1);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code ?? 1);
    });
    child.stdin.end(input);
  });
