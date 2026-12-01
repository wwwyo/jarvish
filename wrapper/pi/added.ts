// The MCP servers the owner added (extensions.ts), connected for Pi as Claude Code connects them: each tool is
// named mcp__<server>__<tool>, and each call is asked of the owner first, as Claude Code's default mode asks
// before a tool it has not been told to allow. Keys are filled in here from the wrapper's environment, from the
// ${NAME}s the server's entry names, and go nowhere else.
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ALLOW, PERMISSION_OPTIONS } from '../answers.ts';
import { permissionQuestion } from '../claude-code/questions.ts';
import type { AskRequest } from '../events.ts';
import { type McpServerEntry, passesToServer, type Skill } from '../extensions.ts';
import { toToolResult } from './tools.ts';

export interface AddedServers {
  tools: AgentTool[];
  /** The servers that could not be reached, by name. */
  failed: string[];
  close(): Promise<void>;
}

export interface AddedServersOptions {
  /** How long one call may take. */
  timeoutMs: number;
  /** Asks the owner on the card; the option id they picked, or null. */
  ask(request: AskRequest): Promise<string | null>;
  /** Where ${NAME}s are read from (the wrapper's environment). */
  env?: NodeJS.ProcessEnv;
  /** Makes the transport (tests connect without a network or a process). */
  transport?: (entry: McpServerEntry, env: NodeJS.ProcessEnv) => Transport;
}

export async function connectAddedServers(
  entries: readonly McpServerEntry[],
  options: AddedServersOptions,
): Promise<AddedServers> {
  const env = options.env ?? process.env;
  const clients: Client[] = [];
  const tools: AgentTool[] = [];
  const failed: string[] = [];
  for (const entry of entries) {
    const client = new Client({ name: 'jarvis-pi', version: '0.1.0' });
    try {
      await client.connect((options.transport ?? transportFor)(entry, env));
      const listed = await client.listTools();
      clients.push(client);
      for (const tool of listed.tools) tools.push(asPiTool(entry.name, tool, client, options));
    } catch (error) {
      console.error(`[jarvis] could not connect the MCP server ${entry.name}:`, error);
      failed.push(entry.name);
      await client.close().catch(() => undefined);
    }
  }
  return {
    tools,
    failed,
    close: async () => {
      await Promise.allSettled(clients.map((client) => client.close()));
    },
  };
}

function asPiTool(
  server: string,
  tool: { name: string; title?: string; description?: string; inputSchema: unknown },
  client: Client,
  options: AddedServersOptions,
): AgentTool {
  const name = `mcp__${server}__${tool.name}`;
  return {
    name,
    label: tool.title ?? tool.name,
    description: tool.description ?? '',
    parameters: tool.inputSchema as AgentTool['parameters'],
    executionMode: 'sequential',
    execute: async (_toolCallId, params, signal): Promise<AgentToolResult> => {
      const args = (params ?? {}) as Record<string, unknown>;
      const choice = await options.ask({
        kind: 'permission',
        question: permissionQuestion(name, args),
        options: PERMISSION_OPTIONS,
        detail: shorten(JSON.stringify(args), 600),
      });
      if (choice !== ALLOW) {
        return { content: [{ type: 'text', text: '持ち主が許可しませんでした。' }], details: undefined, isError: true };
      }
      const result = await client.callTool({ name: tool.name, arguments: args }, undefined, {
        signal,
        timeout: options.timeoutMs,
      });
      return toToolResult(result);
    },
  };
}

/** Fills in the ${NAME}s of a server's entry, leaving out what is never passed to a server (as for Claude Code). */
export function fillVariables(text: string, env: NodeJS.ProcessEnv): string {
  return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, key: string) =>
    passesToServer(key) ? (env[key] ?? '') : '',
  );
}

function transportFor(entry: McpServerEntry, env: NodeJS.ProcessEnv): Transport {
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

/** The skills, as Pi reads them: their names and when to use them in the instructions, the body on request. */
export const READ_SKILL_TOOL = 'read_skill';

export function skillsInstructions(skills: readonly Skill[]): string {
  if (skills.length === 0) return '';
  const lines = skills.map((skill) => `- ${skill.name}: ${skill.description}`);
  return `\n\n持ち主が足したスキル（使うときは ${READ_SKILL_TOOL} で本文を読んで、その手順に従う）:\n${lines.join('\n')}`;
}

export function readSkillTool(skills: readonly Skill[]): AgentTool {
  return {
    name: READ_SKILL_TOOL,
    label: 'スキルを読む',
    description: '持ち主が足したスキルの本文（手順）を読む。名前は指示に並んでいるもの。',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: 'スキルの名前' } },
      required: ['name'],
      additionalProperties: false,
    },
    executionMode: 'sequential',
    execute: async (_toolCallId, params) => {
      const name = (params as { name?: unknown }).name;
      const skill = skills.find((entry) => entry.name === name);
      return skill
        ? { content: [{ type: 'text', text: skill.body }], details: undefined }
        : {
            content: [{ type: 'text', text: `スキル「${String(name)}」はありません。` }],
            details: undefined,
            isError: true,
          };
    },
  };
}

function shorten(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
