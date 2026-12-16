import { Client } from '@modelcontextprotocol/sdk/client/index.js';

import type { McpServerEntry } from './extensions.ts';
import { type MakeTransport, transportFor } from './mcp-client.ts';

const INSPECT_TIMEOUT_MS = 10_000;
const MAX_LISTED = 200;

export interface ServerInside {
  tools: { name: string; title?: string; description?: string }[];
  resources: { uri: string; name: string; description?: string }[];
}

export type Inspect = (entry: McpServerEntry) => Promise<ServerInside>;

export interface InspectOptions {
  transport?: MakeTransport;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export async function inspectServer(entry: McpServerEntry, options: InspectOptions = {}): Promise<ServerInside> {
  const timeout = options.timeoutMs ?? INSPECT_TIMEOUT_MS;
  const client = new Client({ name: 'jarvis-settings', version: '0.1.0' });
  const read = async (): Promise<ServerInside> => {
    await client.connect(await (options.transport ?? transportFor)(entry, options.env ?? process.env), { timeout });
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

function oneLine(text: string): string {
  const first = text.trim().split('\n')[0]?.trim() ?? '';
  return first.length > 200 ? `${first.slice(0, 199)}…` : first;
}
