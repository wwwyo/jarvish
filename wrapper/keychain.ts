import { execFile, spawn } from 'node:child_process';

export const KEYCHAIN_SERVICE = 'jarvish.anthropic-api-key';
export const KEYCHAIN_ACCOUNT = 'anthropic';
export const SECURITY = '/usr/bin/security';
const NOT_FOUND = 44;
const SECURITY_TIMEOUT_MS = 15_000;

const API_KEY = /^sk-ant-[A-Za-z0-9_-]{20,300}$/;

export function isApiKey(value: string): boolean {
  return API_KEY.test(value);
}

export type RunSecurity = (args: readonly string[], input?: string) => Promise<number>;

export interface KeychainOptions {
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

  async stored(): Promise<boolean> {
    return (await this.presence()) === 'kept';
  }

  async presence(): Promise<'kept' | 'absent' | 'unknown'> {
    if (!this.available) return 'absent';
    const code = await this.#run(['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT]);
    return code === 0 ? 'kept' : code === NOT_FOUND ? 'absent' : 'unknown';
  }

  async save(key: string): Promise<boolean> {
    const value = key.trim();
    if (!this.available || !isApiKey(value)) return false;
    const command = `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -w ${value}\n`;
    if ((await this.#run(['-i'], command)) !== 0) return false;
    // oxlint-disable-next-line jarvish/no-comments
    // `security -i` ends well even when a command inside failed, so look for the item.
    return this.stored();
  }

  async remove(): Promise<boolean> {
    if (!this.available) return true;
    await this.#run(['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT]);
    return !(await this.stored());
  }
}

export const API_KEY_HELPER = `${SECURITY} find-generic-password -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -w`;

export type ReadSecurity = (args: readonly string[]) => Promise<string | null>;

export function runSecurityAt(program: string): RunSecurity {
  return (args, input) =>
    new Promise((resolve) => {
      if (input === undefined) {
        execFile(program, [...args], { timeout: SECURITY_TIMEOUT_MS }, (error) => {
          if (!error) return resolve(0);
          const code = (error as NodeJS.ErrnoException).code;
          resolve(typeof code === 'number' ? code : -1);
        });
        return;
      }
      const child = spawn(program, [...args], { stdio: ['pipe', 'ignore', 'ignore'] });
      let settled = false;
      const settle = (code: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(code);
      };
      const timer = setTimeout(() => {
        child.kill();
        settle(-1);
      }, SECURITY_TIMEOUT_MS);
      child.on('error', () => settle(-1));
      child.on('close', (code) => settle(code ?? -1));
      child.stdin.on('error', () => {
        child.kill();
        settle(-1);
      });
      child.stdin.end(input);
    });
}

export function readSecurityAt(program: string): ReadSecurity {
  return (args) =>
    new Promise((resolve) => {
      execFile(program, [...args], { timeout: SECURITY_TIMEOUT_MS, maxBuffer: 64 * 1024 }, (error, stdout) => {
        resolve(error ? null : stdout.replace(/\n$/, ''));
      });
    });
}

export const runSecurity = runSecurityAt(SECURITY);
export const readSecurity = readSecurityAt(SECURITY);
