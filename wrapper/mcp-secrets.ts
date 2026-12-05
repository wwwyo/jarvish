import { execFile } from 'node:child_process';

import { HEADER_NAME } from '../src/header-value.ts';
import { type RunSecurity, runSecurity, SECURITY } from './keychain.ts';

export const MCP_HEADERS_SERVICE = 'jarvish.mcp-headers';
const NOT_FOUND = 44;
const SERVER = /^[A-Za-z0-9_-]{1,40}$/;
const VALUE = /^[\x20-\x7e]{1,2000}$/;
export const MAX_SECRET_HEADERS = 10;

export type ReadSecurity = (args: readonly string[]) => Promise<string | null>;

export interface McpSecretsOptions {
  available?: boolean;
  run?: RunSecurity;
  read?: ReadSecurity;
}

export function areHeaderValues(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  if (entries.length > MAX_SECRET_HEADERS) return false;
  const names = new Set<string>();
  for (const [name, text] of entries) {
    if (!HEADER_NAME.test(name) || typeof text !== 'string' || !VALUE.test(text)) return false;
    if (names.has(name.toLowerCase())) return false;
    names.add(name.toLowerCase());
  }
  return true;
}

export class McpSecrets {
  readonly available: boolean;
  readonly #run: RunSecurity;
  readonly #read: ReadSecurity;

  constructor(options: McpSecretsOptions = {}) {
    this.available = options.available ?? process.platform === 'darwin';
    this.#run = options.run ?? runSecurity;
    this.#read = options.read ?? readSecurity;
  }

  // oxlint-disable-next-line jarvish/no-comments
  /**
   * Keeps the server's headers, replacing what was kept for it. They go to `security -i` on its standard input, as
   * hexadecimal (`-X`), so no value is on a command line and no space or quote in one is read as a word of its own.
   */
  async save(server: string, headers: Record<string, string>): Promise<boolean> {
    if (!this.available || !SERVER.test(server) || !areHeaderValues(headers)) return false;
    if (Object.keys(headers).length === 0) return this.remove(server);
    const hex = Buffer.from(JSON.stringify(headers), 'utf8').toString('hex');
    const command = `add-generic-password -U -s ${MCP_HEADERS_SERVICE} -a ${server} -X ${hex}\n`;
    if ((await this.#run(['-i'], command)) !== 0) return false;
    // oxlint-disable-next-line jarvish/no-comments
    // `security -i` ends well even when a command inside failed, so look for the item.
    return (await this.#run(['find-generic-password', '-s', MCP_HEADERS_SERVICE, '-a', server])) === 0;
  }

  async read(server: string): Promise<Record<string, string> | null> {
    if (!this.available || !SERVER.test(server)) return null;
    const printed = await this.#read(['find-generic-password', '-s', MCP_HEADERS_SERVICE, '-a', server, '-w']);
    if (printed === null) return null;
    try {
      const headers: unknown = JSON.parse(printed);
      return areHeaderValues(headers) ? headers : null;
    } catch {
      return null;
    }
  }

  async remove(server: string): Promise<boolean> {
    if (!this.available || !SERVER.test(server)) return true;
    await this.#run(['delete-generic-password', '-s', MCP_HEADERS_SERVICE, '-a', server]);
    return (await this.#run(['find-generic-password', '-s', MCP_HEADERS_SERVICE, '-a', server])) === NOT_FOUND;
  }
}

export function headersHelper(server: string): string {
  if (!SERVER.test(server)) throw new Error('not a server name');
  return `${SECURITY} find-generic-password -s ${MCP_HEADERS_SERVICE} -a ${server} -w`;
}

export const mcpSecrets = new McpSecrets();

function readSecurity(args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(SECURITY, [...args], { timeout: 15_000, maxBuffer: 64 * 1024 }, (error, stdout) => {
      resolve(error ? null : stdout.trim());
    });
  });
}
