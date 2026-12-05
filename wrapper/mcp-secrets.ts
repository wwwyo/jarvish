// The header values of an MCP server that the owner typed in the settings window or on the card that confirms
// Jarvis's mcp_server_set (a token, a key), kept only in the macOS Keychain on their Mac: never in the wrapper's
// files, its settings, its logs, Claude Code's MCP config or anything the model reads. The server's entry (extensions.ts) keeps only the headers' names. One Keychain item
// a server, holding its headers as a JSON object, so one command prints them as Claude Code's `headersHelper`
// wants them: Claude Code reads them itself, and the wrapper reads them only when it connects to the server
// itself (mcp-client.ts), in memory, for that connection, or to keep them beside a value typed on the card.
import { execFile } from 'node:child_process';

import { HEADER_NAME } from '../src/header-value.ts';
import { type RunSecurity, runSecurity, SECURITY } from './keychain.ts';

/** Where the headers are kept in the login keychain: one item a server, its account the server's name. */
export const MCP_HEADERS_SERVICE = 'jarvish.mcp-headers';
/** `security`'s exit code when the item is not there (errSecItemNotFound). */
const NOT_FOUND = 44;
/** A server's name as extensions.ts takes it, so it is safe in a command line. */
const SERVER = /^[A-Za-z0-9_-]{1,40}$/;
/** A header value: printable ASCII on one line, as HTTP takes it. */
const VALUE = /^[\x20-\x7e]{1,2000}$/;
export const MAX_SECRET_HEADERS = 10;

/** Reads an item's secret: what `security -w` prints, or null when it is not there or could not be read. */
export type ReadSecurity = (args: readonly string[]) => Promise<string | null>;

export interface McpSecretsOptions {
  /** False off macOS, where there is no Keychain. */
  available?: boolean;
  run?: RunSecurity;
  read?: ReadSecurity;
}

/** Whether these are header values the Keychain can keep (names and values as HTTP takes them). */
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
    // `security -i` ends well even when a command inside failed, so look for the item.
    return (await this.#run(['find-generic-password', '-s', MCP_HEADERS_SERVICE, '-a', server])) === 0;
  }

  /**
   * The server's kept headers, for the wrapper's own connection to it and nothing else: never logged, kept or
   * answered. Null when none are kept or the Keychain could not be read.
   */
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

  /** Lets the server's headers go. True when none are kept afterwards. */
  async remove(server: string): Promise<boolean> {
    if (!this.available || !SERVER.test(server)) return true;
    await this.#run(['delete-generic-password', '-s', MCP_HEADERS_SERVICE, '-a', server]);
    return (await this.#run(['find-generic-password', '-s', MCP_HEADERS_SERVICE, '-a', server])) === NOT_FOUND;
  }
}

/** The command Claude Code runs (an MCP server's `headersHelper`): it prints the kept headers to Claude Code only. */
export function headersHelper(server: string): string {
  if (!SERVER.test(server)) throw new Error('not a server name');
  return `${SECURITY} find-generic-password -s ${MCP_HEADERS_SERVICE} -a ${server} -w`;
}

/** The one the wrapper uses; tests make their own. */
export const mcpSecrets = new McpSecrets();

/** Nothing `security` prints goes anywhere but the caller: not to a log, a file or an error. */
function readSecurity(args: readonly string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(SECURITY, [...args], { timeout: 15_000, maxBuffer: 64 * 1024 }, (error, stdout) => {
      resolve(error ? null : stdout.trim());
    });
  });
}
