import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { type CallToolResult, ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';

import { answerElicitation, type ElicitationAsker, elicitationOf } from './elicitation.ts';
import { type McpServerEntry, passesToServer } from './extensions.ts';
import { type MakeTransport, transportFor } from './mcp-client.ts';

export type OwnerServer =
  | { kind: 'added'; name: string; label: string; entry: McpServerEntry }
  | { kind: 'plugin'; name: string; label: string; config: Record<string, unknown> };

export interface OwnerTool {
  name: string;
  server: string;
  tool: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface OwnerServersOptions {
  servers(): readonly OwnerServer[];
  transport?: MakeTransport;
  env?: NodeJS.ProcessEnv;
  connectTimeoutMs?: number;
  callTimeoutMs: number;
}

interface Connected {
  server: OwnerServer;
  client: Client;
  tools: OwnerTool[];
  instructions: string;
}

interface Listing {
  key: string;
  connected: Connected[];
  failed: string[];
  at: number;
}

export const TOOL_SEPARATOR = '__';
const CONNECT_TIMEOUT_MS = 15_000;
const RETRY_FAILED_MS = 60_000;
const MAX_NAME = 44;

export class OwnerServers {
  readonly #options: OwnerServersOptions;
  #listing: Listing | null = null;
  #pending: Promise<Listing> | null = null;
  readonly #asking = new Map<string, ElicitationAsker>();

  constructor(options: OwnerServersOptions) {
    this.#options = options;
  }

  async tools(): Promise<OwnerTool[]> {
    return (await this.#list()).connected.flatMap((each) => each.tools);
  }

  async instructions(): Promise<{ server: string; text: string }[]> {
    return (await this.#list()).connected
      .filter((each) => each.instructions)
      .map((each) => ({ server: each.server.name, text: each.instructions }));
  }

  async failed(): Promise<string[]> {
    return (await this.#list()).failed;
  }

  find(name: string): OwnerTool | null {
    for (const each of this.#listing?.connected ?? []) {
      const found = each.tools.find((tool) => tool.name === name);
      if (found) return found;
    }
    return null;
  }

  label(server: string): string {
    return this.#options.servers().find((each) => each.name === server)?.label ?? server;
  }

  async call(
    name: string,
    args: Record<string, unknown>,
    asker: ElicitationAsker,
    signal?: AbortSignal,
  ): Promise<CallToolResult> {
    const listing = await this.#list();
    for (const each of listing.connected) {
      const tool = each.tools.find((candidate) => candidate.name === name);
      if (!tool) continue;
      this.#asking.set(each.server.name, asker);
      try {
        return (await each.client.callTool({ name: tool.tool, arguments: args }, undefined, {
          timeout: this.#options.callTimeoutMs,
          ...(signal ? { signal } : {}),
        })) as CallToolResult;
      } finally {
        if (this.#asking.get(each.server.name) === asker) this.#asking.delete(each.server.name);
      }
    }
    return { content: [{ type: 'text', text: `There is no tool ${name}.` }], isError: true };
  }

  async close(): Promise<void> {
    const listing = this.#listing;
    this.#listing = null;
    if (listing) await Promise.allSettled(listing.connected.map((each) => each.client.close()));
  }

  async #list(): Promise<Listing> {
    const servers = this.#options.servers();
    const key = JSON.stringify(servers);
    const listing = this.#listing;
    if (listing && listing.key === key && (listing.failed.length === 0 || Date.now() - listing.at < RETRY_FAILED_MS)) {
      return listing;
    }
    if (this.#pending) return this.#pending;
    this.#pending = this.#connect(key, servers).finally(() => {
      this.#pending = null;
    });
    return this.#pending;
  }

  async #connect(key: string, servers: readonly OwnerServer[]): Promise<Listing> {
    const before = this.#listing;
    const kept = new Map(
      before && before.key === key ? before.connected.map((each) => [each.server.name, each] as const) : [],
    );
    if (before && before.key !== key) {
      await Promise.allSettled(before.connected.map((each) => each.client.close()));
    }
    const results = await Promise.allSettled(
      servers.map((server) => kept.get(server.name) ?? this.#connectOne(server)),
    );
    const connected: Connected[] = [];
    const failed: string[] = [];
    results.forEach((result, index) => {
      const server = servers[index];
      if (!server) return;
      if (result.status === 'fulfilled') connected.push(result.value);
      else {
        console.error(`[jarvis] could not connect the MCP server ${server.name}:`, result.reason);
        failed.push(server.label);
      }
    });
    const listing = { key, connected, failed, at: Date.now() };
    this.#listing = listing;
    return listing;
  }

  async #connectOne(server: OwnerServer): Promise<Connected> {
    const timeout = this.#options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    const client = new Client(
      { name: 'jarvis-owner-servers', version: '0.1.0' },
      { capabilities: { elicitation: { form: {}, url: {} } } },
    );
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      const asker = this.#asking.get(server.name);
      if (!asker) return { action: 'decline' };
      const answer = await answerElicitation(
        elicitationOf({ serverName: server.name, ...request.params }),
        server.label,
        asker,
      );
      return answer as { action: 'accept' | 'decline' | 'cancel' };
    });
    /* oxlint-disable jarvish/no-comments */
    // One deadline for the whole connection: the SDK's request timeout does not cover the transport's start
    // (an SSE server that never sends its endpoint would wait forever).
    /* oxlint-enable jarvish/no-comments */
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`connecting took over ${timeout} ms`)), timeout);
    });
    try {
      return await Promise.race([
        (async () => {
          await client.connect(await this.#transport(server), { timeout });
          const listed = await client.listTools(undefined, { timeout });
          return {
            server,
            client,
            instructions: client.getInstructions()?.trim() ?? '',
            tools: listed.tools.map((tool) => ({
              name: exposedName(server.name, tool.name),
              server: server.name,
              tool: tool.name,
              ...(tool.title ? { title: tool.title } : {}),
              description: tool.description ?? '',
              inputSchema: tool.inputSchema as Record<string, unknown>,
            })),
          };
        })(),
        deadline,
      ]);
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  #transport(server: OwnerServer): Promise<Transport> | Transport {
    const env = this.#options.env ?? process.env;
    if (server.kind === 'added') return (this.#options.transport ?? transportFor)(server.entry, env);
    return pluginTransport(server.config, env);
  }
}

export function exposedName(server: string, tool: string): string {
  const name = `${server}${TOOL_SEPARATOR}${tool}`;
  if (name.length <= MAX_NAME) return name;
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return `${name.slice(0, MAX_NAME - 7)}_${hash.toString(36).slice(0, 6)}`;
}

export function pluginTransport(config: Record<string, unknown>, from: NodeJS.ProcessEnv): Transport {
  const env = Object.fromEntries(Object.entries(from).filter(([key]) => passesToServer(key)));
  const fill = (value: unknown) => (typeof value === 'string' ? expand(value, env) : '');
  if (typeof config.command === 'string') {
    const named = config.env && typeof config.env === 'object' ? (config.env as Record<string, unknown>) : {};
    return new StdioClientTransport({
      command: fill(config.command),
      args: Array.isArray(config.args) ? config.args.map(fill) : [],
      env: Object.fromEntries(Object.entries(named).map(([key, value]) => [key, fill(value)])),
      ...(typeof config.cwd === 'string' ? { cwd: fill(config.cwd) } : {}),
      stderr: 'ignore',
    });
  }
  const url = new URL(fill(config.url));
  const given = config.headers && typeof config.headers === 'object' ? (config.headers as Record<string, unknown>) : {};
  const headers = Object.fromEntries(Object.entries(given).map(([key, value]) => [key, fill(value)]));
  return config.type === 'sse'
    ? new SSEClientTransport(url, { requestInit: { headers } })
    : new StreamableHTTPClientTransport(url, { requestInit: { headers } });
}

export function expand(text: string, env: NodeJS.ProcessEnv): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, key: string, fallback?: string) => {
    const value = env[key];
    return value !== undefined && value !== '' ? value : (fallback ?? '');
  });
}
