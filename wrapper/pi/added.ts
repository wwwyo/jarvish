import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

import { ALLOW, permissionOptions } from '../answers.ts';
import { permissionQuestion } from '../claude-code/questions.ts';
import type { ActionRequest } from '../events.ts';
import { type McpServerEntry, runsWithoutAsking, type Skill } from '../extensions.ts';
import { type MakeTransport, transportFor } from '../mcp-client.ts';
import type { Words } from '../words/index.ts';
import { toToolResult } from './tools.ts';

const CONNECT_TIMEOUT_MS = 15_000;

export interface AddedServers {
  tools: AgentTool[];
  instructions: { server: string; text: string }[];
  failed: string[];
  close(): Promise<void>;
}

export interface AddedServersOptions {
  timeoutMs: number;
  connectTimeoutMs?: number;
  action(request: ActionRequest): Promise<string | null>;
  words(): Words;
  env?: NodeJS.ProcessEnv;
  transport?: MakeTransport;
}

export async function connectAddedServers(
  entries: readonly McpServerEntry[],
  options: AddedServersOptions,
): Promise<AddedServers> {
  const env = options.env ?? process.env;
  const timeout = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  const connectOptions = { timeout };
  const results = await Promise.allSettled(
    entries.map(async (entry) => {
      const client = new Client({ name: 'jarvis-pi', version: '0.1.0' });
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
            await client.connect(await (options.transport ?? transportFor)(entry, env), connectOptions);
            const listed = await client.listTools(undefined, connectOptions);
            return {
              client,
              tools: listed.tools.map((tool) => asPiTool(entry, tool, client, options)),
              instructions: client.getInstructions()?.trim() ?? '',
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
    }),
  );
  const clients: Client[] = [];
  const tools: AgentTool[] = [];
  const instructions: AddedServers['instructions'] = [];
  const failed: string[] = [];
  results.forEach((result, index) => {
    const entry = entries[index];
    if (!entry) return;
    if (result.status === 'fulfilled') {
      clients.push(result.value.client);
      tools.push(...result.value.tools);
      if (result.value.instructions) instructions.push({ server: entry.name, text: result.value.instructions });
    } else {
      console.error(`[jarvis] could not connect the MCP server ${entry.name}:`, result.reason);
      failed.push(entry.name);
    }
  });
  return {
    tools,
    instructions,
    failed,
    close: async () => {
      await Promise.allSettled(clients.map((client) => client.close()));
    },
  };
}

function asPiTool(
  entry: McpServerEntry,
  tool: { name: string; title?: string; description?: string; inputSchema: unknown },
  client: Client,
  options: AddedServersOptions,
): AgentTool {
  const name = `mcp__${entry.name}__${tool.name}`;
  const asks = !runsWithoutAsking(entry, tool.name);
  return {
    name,
    label: tool.title ?? tool.name,
    description: tool.description ?? '',
    parameters: tool.inputSchema as AgentTool['parameters'],
    executionMode: 'sequential',
    execute: async (_toolCallId, params, signal): Promise<AgentToolResult> => {
      const args = (params ?? {}) as Record<string, unknown>;
      if (asks) {
        const w = options.words();
        const choice = await options.action({
          kind: 'permission',
          question: permissionQuestion(name, args, w),
          options: permissionOptions(w),
          detail: shorten(JSON.stringify(args), 600),
        });
        if (choice !== ALLOW) {
          return {
            content: [{ type: 'text', text: 'The user did not allow it.' }],
            details: undefined,
            isError: true,
          };
        }
      }
      const result = await client.callTool({ name: tool.name, arguments: args }, undefined, {
        signal,
        timeout: options.timeoutMs,
      });
      return toToolResult(result);
    },
  };
}

export { fillPlaceholders } from '../mcp-client.ts';

export function serverInstructions(instructions: AddedServers['instructions']): string {
  if (instructions.length === 0) return '';
  const parts = instructions.map(({ server, text }) => `### ${server}\n${text}`);
  return `\n\nHow to use the MCP servers the user added (as each server describes itself):\n${parts.join('\n\n')}`;
}

export const READ_SKILL_TOOL = 'read_skill';

export function skillsInstructions(skills: readonly Skill[]): string {
  if (skills.length === 0) return '';
  const lines = skills.map((skill) => `- ${skill.name}: ${skill.description}`);
  return `\n\nSkills (to use one, read its body with ${READ_SKILL_TOOL} and follow its steps):\n${lines.join('\n')}`;
}

export function readSkillTool(skills: readonly Skill[]): AgentTool {
  return {
    name: READ_SKILL_TOOL,
    label: 'Read a skill',
    description: 'Reads the body (the steps) of a skill. Its name is one of those listed in your instructions.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: "The skill's name" } },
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
            content: [{ type: 'text', text: `There is no skill "${String(name)}".` }],
            details: undefined,
            isError: true,
          };
    },
  };
}

function shorten(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}
