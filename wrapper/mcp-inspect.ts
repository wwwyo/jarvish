// What an MCP server the owner added offers, read for the settings window's page of that server: its tools (each
// with the switch that lets it run without asking) and its resources (each with the switch that has Jarvis load it at
// every start, always.ts). The wrapper connects for this one read and lets go; nothing it reads is kept.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';

import type { McpServerEntry } from './extensions.ts';
import { transportFor } from './mcp-client.ts';

/** How long the whole read may take before the page shows that the server could not be reached. */
const INSPECT_TIMEOUT_MS = 10_000;
/** At most this many of each are shown. */
const MAX_LISTED = 200;

export interface ServerInside {
  tools: { name: string; title?: string; description?: string }[];
  resources: { uri: string; name: string; description?: string }[];
}

export type Inspect = (entry: McpServerEntry) => Promise<ServerInside>;

export interface InspectOptions {
  /** Makes the transport (tests reach a server in memory). */
  transport?: (entry: McpServerEntry, env: NodeJS.ProcessEnv) => Transport;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

/** Lists the server's tools and resources. A server without resources lists none; any other failure throws. */
export async function inspectServer(entry: McpServerEntry, options: InspectOptions = {}): Promise<ServerInside> {
  const timeout = options.timeoutMs ?? INSPECT_TIMEOUT_MS;
  const client = new Client({ name: 'jarvis-settings', version: '0.1.0' });
  const read = async (): Promise<ServerInside> => {
    await client.connect((options.transport ?? transportFor)(entry, options.env ?? process.env), { timeout });
    const listed = await client.listTools(undefined, { timeout });
    const capabilities = client.getServerCapabilities();
    const resources = capabilities?.resources ? (await client.listResources(undefined, { timeout })).resources : [];
    return {
      tools: listed.tools.slice(0, MAX_LISTED).map((tool) => ({
        name: tool.name,
        ...(tool.title ? { title: tool.title } : {}),
        ...(tool.description ? { description: oneLine(tool.description) } : {}),
      })),
      resources: resources.slice(0, MAX_LISTED).map((resource) => ({
        uri: resource.uri,
        name: resource.title ?? resource.name,
        ...(resource.description ? { description: oneLine(resource.description) } : {}),
      })),
    };
  };
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await client.close().catch(() => undefined);
  }
}

/** A description's first line, cut short: the page shows it under the name. */
function oneLine(text: string): string {
  const first = text.trim().split('\n')[0]?.trim() ?? '';
  return first.length > 200 ? `${first.slice(0, 199)}…` : first;
}
