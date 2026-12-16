import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { VOICE_HARNESS_PREFIX } from '../control/control.ts';
import { PROVISIONAL } from '../control/tools.ts';

export interface McpTools {
  tools: AgentTool[];
  provisional: boolean;
  instructions: string;
  close(): Promise<void>;
}

export interface McpToolsOptions {
  url: string;
  token: string;
  timeoutMs: number;
  fetch?: typeof fetch;
}

export async function connectMcpTools(options: McpToolsOptions): Promise<McpTools> {
  const transport = new StreamableHTTPClientTransport(new URL(options.url), {
    requestInit: { headers: { authorization: `Bearer ${options.token}` } },
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const client = new Client({ name: 'jarvis-pi', version: '0.1.0' });
  await client.connect(transport);
  const { tools } = await client.listTools();
  return {
    instructions: client.getInstructions()?.trim() ?? '',
    provisional: tools.some((tool) => tool._meta?.[PROVISIONAL] === true),
    tools: tools.map((tool): AgentTool => ({
      name: `${VOICE_HARNESS_PREFIX}${tool.name}`,
      label: tool.title ?? tool.name,
      description: tool.description ?? '',
      parameters: tool.inputSchema,
      executionMode: 'sequential',
      execute: async (_toolCallId, params, signal) => {
        const result = await client.callTool(
          { name: tool.name, arguments: (params ?? {}) as Record<string, unknown> },
          undefined,
          { signal, timeout: options.timeoutMs },
        );
        return toToolResult(result);
      },
    })),
    close: () => client.close(),
  };
}

export function toToolResult(result: unknown): AgentToolResult {
  const raw = (result ?? {}) as { content?: unknown; isError?: unknown };
  const parts = Array.isArray(raw.content) ? raw.content : [];
  const content: (TextContent | ImageContent)[] = [];
  for (const part of parts as Record<string, unknown>[]) {
    if (part?.type === 'text' && typeof part.text === 'string') {
      content.push({ type: 'text', text: part.text });
    } else if (part?.type === 'image' && typeof part.data === 'string' && typeof part.mimeType === 'string') {
      content.push({ type: 'image', data: part.data, mimeType: part.mimeType });
    }
  }
  if (content.length === 0) content.push({ type: 'text', text: raw.isError === true ? 'failed' : 'done' });
  return { content, details: undefined, ...(raw.isError === true ? { isError: true } : {}) };
}
