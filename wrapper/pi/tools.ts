import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import type { ImageContent, TextContent } from '@earendil-works/pi-ai';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { type Role, ROLES, roleUrl } from '../control/control.ts';
import { PROVISIONAL } from '../control/tools.ts';
import type { ElicitationAsker } from '../elicitation.ts';
import type { OwnerServers } from '../owner-servers.ts';

export interface McpTools {
  tools: AgentTool[];
  provisional: boolean;
  instructions: string;
  failed: string[];
  close(): Promise<void>;
}

export interface McpToolsOptions {
  url: string;
  token: string;
  timeoutMs: number;
  fetch?: typeof fetch;
  owners?: Pick<OwnerServers, 'tools' | 'instructions' | 'failed' | 'call'>;
  asker?: ElicitationAsker;
}

interface RoleTools {
  role: Role;
  client: Client;
  tools: AgentTool[];
  provisional: boolean;
  instructions: string;
}

export async function connectMcpTools(options: McpToolsOptions): Promise<McpTools> {
  const roles: RoleTools[] = [];
  try {
    for (const role of ROLES) roles.push(await connectRole(role, options));
  } catch (error) {
    await Promise.allSettled(roles.map((each) => each.client.close()));
    throw error;
  }
  const owners = options.owners;
  const [ownerTools, ownerInstructions, failed] = owners
    ? await Promise.all([owners.tools(), owners.instructions(), owners.failed()])
    : [[], [], []];
  const asker = options.asker;
  return {
    instructions: [
      ...roles.filter((each) => each.instructions).map((each) => `### ${each.role}\n${each.instructions}`),
      ...ownerInstructions.map(({ server, text }) => `### ${server}\n${text}`),
    ].join('\n\n'),
    provisional: roles.some((each) => each.provisional),
    failed,
    tools: [
      ...roles.flatMap((each) => each.tools),
      ...(owners && asker
        ? ownerTools.map((tool): AgentTool => ({
            name: `mcp__${tool.name}`,
            label: tool.title ?? tool.tool,
            description: tool.description,
            parameters: tool.inputSchema as AgentTool['parameters'],
            executionMode: 'sequential',
            execute: async (_toolCallId, params, signal) =>
              toToolResult(await owners.call(tool.name, (params ?? {}) as Record<string, unknown>, asker, signal)),
          }))
        : []),
    ],
    close: async () => {
      await Promise.allSettled(roles.map((each) => each.client.close()));
    },
  };
}

async function connectRole(role: Role, options: McpToolsOptions): Promise<RoleTools> {
  const transport = new StreamableHTTPClientTransport(new URL(roleUrl(options.url, role)), {
    requestInit: { headers: { authorization: `Bearer ${options.token}` } },
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const client = new Client({ name: 'jarvis-pi', version: '0.1.0' });
  await client.connect(transport);
  const { tools } = client.getServerCapabilities()?.tools ? await client.listTools() : { tools: [] };
  return {
    role,
    client,
    instructions: client.getInstructions()?.trim() ?? '',
    provisional: tools.some((tool) => tool._meta?.[PROVISIONAL] === true),
    tools: tools.map((tool): AgentTool => ({
      name: `mcp__${role}__${tool.name}`,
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
