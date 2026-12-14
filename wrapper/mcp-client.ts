import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike, Transport } from '@modelcontextprotocol/sdk/shared/transport.js';

import { type McpServerEntry, passesToServer, placeholdersOf } from './extensions.ts';
import { legacyHeaderSecrets } from './legacy-header-secrets.ts';
import { secretsKeychain } from './secrets.ts';

export type MakeTransport = (entry: McpServerEntry, env: NodeJS.ProcessEnv) => Transport | Promise<Transport>;

export type ReadKept = (server: string) => Promise<Record<string, string> | null>;

export type ReadSecret = (name: string) => Promise<string | null>;

export async function withSecrets(
  entry: McpServerEntry,
  env: NodeJS.ProcessEnv,
  readSecret: ReadSecret = (name) => secretsKeychain.read(name),
): Promise<NodeJS.ProcessEnv> {
  const filled: NodeJS.ProcessEnv = { ...env };
  for (const name of placeholdersOf(entry)) {
    if (!passesToServer(name)) continue;
    const value = await readSecret(name);
    if (value !== null) filled[name] = value;
  }
  return filled;
}

export function fillPlaceholders(text: string, env: NodeJS.ProcessEnv): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, key: string) =>
    passesToServer(key) ? (env[key] ?? '') : '',
  );
}

export async function headersFor(
  entry: McpServerEntry,
  env: NodeJS.ProcessEnv,
  readKept: ReadKept = (server) => legacyHeaderSecrets.read(server),
): Promise<Record<string, string>> {
  const headers = Object.fromEntries(
    Object.entries(entry.headers ?? {}).map(([key, value]) => [key, fillPlaceholders(value, env)]),
  );
  const named = entry.secretHeaders ?? [];
  if (named.length === 0) return headers;
  const kept = (await readKept(entry.name)) ?? {};
  for (const name of named) if (kept[name] !== undefined) headers[name] = kept[name];
  return headers;
}

export interface TransportOptions {
  readKept?: ReadKept;
  readSecret?: ReadSecret;
  fetch?: FetchLike;
}

export async function transportFor(
  entry: McpServerEntry,
  given: NodeJS.ProcessEnv,
  { readKept, readSecret, fetch }: TransportOptions = {},
): Promise<Transport> {
  const env = await withSecrets(entry, given, readSecret);
  const fill = (text: string) => fillPlaceholders(text, env);
  if (entry.type === 'stdio') {
    const named: Record<string, string> = {};
    for (const key of entry.env ?? [])
      if (passesToServer(key) && env[key] !== undefined) named[key] = env[key] as string;
    // oxlint-disable-next-line jarvish/no-comments
    // The SDK adds only the basics (PATH, HOME and the like) to these.
    return new StdioClientTransport({
      command: fill(entry.command ?? ''),
      args: (entry.args ?? []).map(fill),
      env: named,
      stderr: 'ignore',
    });
  }
  const headers = await headersFor(entry, env, readKept);
  const url = new URL(fill(entry.url ?? ''));
  const through = fetch ? { fetch } : {};
  return entry.type === 'sse'
    ? new SSEClientTransport(url, { requestInit: { headers }, ...through })
    : new StreamableHTTPClientTransport(url, { requestInit: { headers }, ...through });
}
