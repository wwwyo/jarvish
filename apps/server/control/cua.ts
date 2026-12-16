import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

import { BIN_DIR, BUNDLED, ROOT } from '../bundled.ts';

export const CUA_DRIVER_VERSION = '0.73.7';

export type DriverContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: string; [key: string]: unknown };

export interface DriverTool {
  name: string;
  inputSchema: Record<string, unknown>;
}

export type DriverTools = { ok: true; tools: DriverTool[] } | { ok: false; message: string };

export type DriverAnswer =
  { ok: true; content: DriverContent[]; structured: unknown; isError: boolean } | { ok: false; message: string };

export interface Driver {
  tools(): Promise<DriverTools>;
  call(name: string, args: Record<string, unknown>): Promise<DriverAnswer>;
  close(): Promise<void>;
}

export interface DriverProgram {
  command: string;
  args: string[];
}

const ARGS = ['mcp', '--embedded', '--direct', '--grant', 'existing-profile'];
const CALL_TIMEOUT_MS = 120_000;
const RETRY_AFTER_MS = 30_000;

export function cuaProgram(bundled: boolean = BUNDLED): DriverProgram {
  if (bundled) return { command: join(BIN_DIR, 'cua-driver'), args: ARGS };
  const binaries = join(ROOT, 'apps', 'desktop', 'src-tauri', 'binaries');
  const built = existsSync(binaries) ? readdirSync(binaries).find((name) => name.startsWith('cua-driver-')) : undefined;
  return { command: built ? join(binaries, built) : 'cua-driver', args: ARGS };
}

export function cuaEnv(home: string, hostId: string): Record<string, string> {
  return {
    CUA_DRIVER_EMBEDDED: '1',
    CUA_DRIVER_HOST_BUNDLE_ID: hostId,
    CUA_DRIVER_RS_HOME: home,
    CUA_DRIVER_RS_UPDATE_CHECK: 'false',
    CUA_TELEMETRY: 'off',
    DO_NOT_TRACK: '1',
    CUA_LOG: 'error',
  };
}

interface Connected {
  client: Client;
  tools: DriverTool[];
  alive: boolean;
}

export class CuaDriver implements Driver {
  readonly #program: DriverProgram;
  readonly #env: Record<string, string>;
  #connecting: Promise<Connected> | null = null;
  #failed: { message: string; at: number } | null = null;
  #closed = false;

  constructor(program: DriverProgram, env: Record<string, string>) {
    this.#program = program;
    this.#env = env;
  }

  async tools(): Promise<DriverTools> {
    const connected = await this.#connect();
    return 'message' in connected ? { ok: false, message: connected.message } : { ok: true, tools: connected.tools };
  }

  async call(name: string, args: Record<string, unknown>): Promise<DriverAnswer> {
    const connected = await this.#connect();
    if ('message' in connected) return { ok: false, message: connected.message };
    try {
      const result = await connected.client.callTool({ name, arguments: args }, undefined, {
        timeout: CALL_TIMEOUT_MS,
      });
      return {
        ok: true,
        content: Array.isArray(result.content) ? (result.content as DriverContent[]) : [],
        structured: result.structuredContent ?? null,
        isError: result.isError === true,
      };
    } catch (error) {
      return { ok: true, content: [{ type: 'text', text: messageOf(error) }], structured: null, isError: true };
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    const connecting = this.#connecting;
    this.#connecting = null;
    if (!connecting) return;
    try {
      await (await connecting).client.close();
    } catch {
      return;
    }
  }

  async #connect(): Promise<Connected | { message: string }> {
    if (this.#closed) return { message: 'Jarvis is stopping.' };
    if (!this.#connecting && this.#failed && Date.now() - this.#failed.at < RETRY_AFTER_MS) {
      return { message: this.#failed.message };
    }
    let connecting = (this.#connecting ??= this.#start());
    try {
      let connected = await connecting;
      if (!connected.alive) {
        if (this.#connecting === connecting) this.#connecting = this.#start();
        connecting = this.#connecting ?? this.#start();
        connected = await connecting;
      }
      this.#failed = null;
      return connected;
    } catch (error) {
      if (this.#connecting === connecting) this.#connecting = null;
      this.#failed = { message: messageOf(error), at: Date.now() };
      return { message: this.#failed.message };
    }
  }

  async #start(): Promise<Connected> {
    const transport = new StdioClientTransport({
      command: this.#program.command,
      args: this.#program.args,
      env: { ...inherited(), ...this.#env },
      stderr: 'ignore',
    });
    const client = new Client({ name: 'jarvis', version: '1.0.0' });
    const connected: Connected = { client, tools: [], alive: true };
    client.onclose = () => {
      connected.alive = false;
    };
    await client.connect(transport);
    try {
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : {});
        for (const tool of page.tools) connected.tools.push({ name: tool.name, inputSchema: tool.inputSchema });
        cursor = page.nextCursor;
      } while (cursor);
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
    return connected;
  }
}

function inherited(): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const key of ['HOME', 'PATH', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL', '__CF_USER_TEXT_ENCODING']) {
    const value = process.env[key];
    if (value !== undefined) kept[key] = value;
  }
  return kept;
}

function messageOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 300 ? `${line.slice(0, 299)}…` : line || 'no answer';
}
