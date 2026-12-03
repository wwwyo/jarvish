// How the wrapper itself reaches an MCP server the owner added (extensions.ts): for Pi's tools, and for the
// resources Jarvis always loads (always.ts). Keys are filled in here from the wrapper's environment, from the
// ${NAME}s the server's entry names, and go nowhere else.
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';

import { type McpServerEntry, passesToServer } from './extensions.ts';

/** Fills in the ${NAME}s of a server's entry, leaving out what is never passed to a server (as for Claude Code). */
export function fillVariables(text: string, env: NodeJS.ProcessEnv): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, key: string) =>
    passesToServer(key) ? (env[key] ?? '') : '',
  );
}

export function transportFor(entry: McpServerEntry, env: NodeJS.ProcessEnv): Transport {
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
  const headers = Object.fromEntries(Object.entries(entry.headers ?? {}).map(([key, value]) => [key, fill(value)]));
  const url = new URL(fill(entry.url ?? ''));
  return entry.type === 'sse'
    ? new SSEClientTransport(url, { requestInit: { headers } })
    : new StreamableHTTPClientTransport(url, { requestInit: { headers } });
}
