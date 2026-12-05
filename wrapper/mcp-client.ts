// How the wrapper itself reaches an MCP server the owner added (extensions.ts): for Pi's tools, the resources Jarvis
// always loads (always.ts) and the settings window's page of a server (mcp-inspect.ts). Keys are filled in here, for
// this connection only: each ${NAME} from the variables the owner keeps in Jarvis (variables.ts, read from the macOS
// Keychain), else from the wrapper's environment, and header values from before variables from their Keychain item
// (mcp-secrets.ts). They go nowhere else.
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';

import { type McpServerEntry, passesToServer, variablesOf } from './extensions.ts';
import { mcpSecrets } from './mcp-secrets.ts';
import { variableSecrets } from './variables.ts';

/** Makes the transport to a server (tests reach one in memory). */
export type MakeTransport = (entry: McpServerEntry, env: NodeJS.ProcessEnv) => Transport | Promise<Transport>;

/** The header values the owner typed for a server, or null (mcp-secrets.ts). */
export type ReadKept = (server: string) => Promise<Record<string, string> | null>;

/** A variable's value kept in Jarvis, or null when none is (variables.ts). */
export type ReadVariable = (name: string) => Promise<string | null>;

/** The environment with the variables the server names that Jarvis keeps filled in from the Keychain, in memory. */
export async function withVariables(
  entry: McpServerEntry,
  env: NodeJS.ProcessEnv,
  readVariable: ReadVariable = (name) => variableSecrets.read(name),
): Promise<NodeJS.ProcessEnv> {
  const filled: NodeJS.ProcessEnv = { ...env };
  for (const name of variablesOf(entry)) {
    if (!passesToServer(name)) continue;
    const value = await readVariable(name);
    if (value !== null) filled[name] = value;
  }
  return filled;
}

/** Fills in the ${NAME}s of a server's entry, leaving out what is never passed to a server (as for Claude Code). */
export function fillVariables(text: string, env: NodeJS.ProcessEnv): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, key: string) =>
    passesToServer(key) ? (env[key] ?? '') : '',
  );
}

/**
 * The headers the wrapper sends: the entry's own, filled in, and the values kept in the Keychain for the headers the
 * entry names as kept there (no other header a Keychain item may hold).
 */
export async function headersFor(
  entry: McpServerEntry,
  env: NodeJS.ProcessEnv,
  readKept: ReadKept = (server) => mcpSecrets.read(server),
): Promise<Record<string, string>> {
  const headers = Object.fromEntries(
    Object.entries(entry.headers ?? {}).map(([key, value]) => [key, fillVariables(value, env)]),
  );
  const named = entry.secretHeaders ?? [];
  if (named.length === 0) return headers;
  const kept = (await readKept(entry.name)) ?? {};
  for (const name of named) if (kept[name] !== undefined) headers[name] = kept[name];
  return headers;
}

export async function transportFor(
  entry: McpServerEntry,
  given: NodeJS.ProcessEnv,
  readKept?: ReadKept,
  readVariable?: ReadVariable,
): Promise<Transport> {
  const env = await withVariables(entry, given, readVariable);
  const fill = (text: string) => fillVariables(text, env);
  if (entry.type === 'stdio') {
    const named: Record<string, string> = {};
    for (const key of entry.env ?? [])
      if (passesToServer(key) && env[key] !== undefined) named[key] = env[key] as string;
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
  return entry.type === 'sse'
    ? new SSEClientTransport(url, { requestInit: { headers } })
    : new StreamableHTTPClientTransport(url, { requestInit: { headers } });
}
