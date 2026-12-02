// Pi's tools are the wrapper's own MCP server, the same one Claude Code gets: show_ui, the visuals and the
// tools for the Mac. Every call goes through that server, so the Mac steps pass the same policy (allow, ask on
// the card, or deny) whichever harness asked. Nothing here decides what may run.
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/** The prefix Claude Code gives these tools, so Jarvis's instructions name them the same way for every harness. */
export const JARVIS_TOOL_PREFIX = 'mcp__jarvis__';

export interface McpTools {
  tools: AgentTool[];
  /** What the server says about its tools, for Pi's prompt (Claude Code shows it to Claude the same way). */
  instructions: string;
  close(): Promise<void>;
}

export interface McpToolsOptions {
  url: string;
  token: string;
  /**
   * How long one call may take. A Mac step can wait on the owner's answer on the card, so this is longer than
   * the question's own limit.
   */
  timeoutMs: number;
  /** Replaces fetch (tests reach the wrapper's app without a port). */
  fetch?: typeof fetch;
}

/** Connects to the wrapper's MCP server and turns each of its tools into a Pi tool. */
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
    tools: tools.map(
      (tool): AgentTool => ({
        name: `${JARVIS_TOOL_PREFIX}${tool.name}`,
        label: tool.title ?? tool.name,
        description: tool.description ?? '',
        parameters: tool.inputSchema,
        // Mac steps and their questions come one at a time, as the owner answers them one at a time.
        executionMode: 'sequential',
        execute: async (_toolCallId, params, signal) => {
          const result = await client.callTool(
            { name: tool.name, arguments: (params ?? {}) as Record<string, unknown> },
            undefined,
            { signal, timeout: options.timeoutMs },
          );
          return toToolResult(result);
        },
      }),
    ),
    close: () => client.close(),
  };
}

/** An MCP tool result as Pi reads it: text and pictures, and whether it failed. */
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
