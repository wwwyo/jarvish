// The MCP servers the owner added (extensions.ts), connected for Pi as Claude Code connects them: each tool is
// named mcp__<server>__<tool>, and each call is asked of the owner first, as Claude Code's default mode asks
// before a tool it has not been told to allow. How a server is reached, and its keys filled in, is mcp-client.ts.
// A server's own instructions (how to use it) go into Pi's instructions, as Claude Code shows them to Claude.
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ALLOW, permissionOptions } from '../answers.ts';
import { permissionQuestion } from '../claude-code/questions.ts';
import type { AskRequest } from '../events.ts';
import { type McpServerEntry, runsWithoutAsking, type Skill } from '../extensions.ts';
import { transportFor } from '../mcp-client.ts';
import type { Words } from '../words/index.ts';
import { toToolResult } from './tools.ts';

/** A server that does not answer within this long is left out, so the first message is not held up. */
const CONNECT_TIMEOUT_MS = 15_000;

export interface AddedServers {
  tools: AgentTool[];
  /** The instructions the connected servers gave, by server, in the order they were added. */
  instructions: { server: string; text: string }[];
  /** The servers that could not be reached, by name. */
  failed: string[];
  close(): Promise<void>;
}

export interface AddedServersOptions {
  /** How long one call may take. */
  timeoutMs: number;
  /** How long connecting to a server and listing its tools may take. */
  connectTimeoutMs?: number;
  /** Asks the owner on the card; the option id they picked, or null. */
  ask(request: AskRequest): Promise<string | null>;
  /** The owner's words for the card, in the language picked when the call is asked. */
  words(): Words;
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
  const timeout = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  const connectOptions = { timeout };
  // All at once, so one slow server does not hold up the others; tools keep the order the servers were added in.
  const results = await Promise.allSettled(
    entries.map(async (entry) => {
      const client = new Client({ name: 'jarvis-pi', version: '0.1.0' });
      // One deadline for the whole connection: the SDK's request timeout does not cover the transport's start
      // (an SSE server that never sends its endpoint would wait forever).
      let timer: NodeJS.Timeout | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`connecting took over ${timeout} ms`)), timeout);
      });
      try {
        return await Promise.race([
          (async () => {
            await client.connect((options.transport ?? transportFor)(entry, env), connectOptions);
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
  // Fixed for this connection: changing what runs without asking reconnects the servers.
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
        const choice = await options.ask({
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

export { fillVariables } from '../mcp-client.ts';

/** What each added server says about how to use it, for Pi's instructions. */
export function serverInstructions(instructions: AddedServers['instructions']): string {
  if (instructions.length === 0) return '';
  const parts = instructions.map(({ server, text }) => `### ${server}\n${text}`);
  return `\n\nHow to use the MCP servers the user added (as each server describes itself):\n${parts.join('\n\n')}`;
}

/** The skills, as Pi reads them: their names and when to use them in the instructions, the body on request. */
export const READ_SKILL_TOOL = 'read_skill';

export function skillsInstructions(skills: readonly Skill[]): string {
  if (skills.length === 0) return '';
  const lines = skills.map((skill) => `- ${skill.name}: ${skill.description}`);
  return `\n\nSkills the user added (to use one, read its body with ${READ_SKILL_TOOL} and follow its steps):\n${lines.join('\n')}`;
}

export function readSkillTool(skills: readonly Skill[]): AgentTool {
  return {
    name: READ_SKILL_TOOL,
    label: 'Read a skill',
    description:
      'Reads the body (the steps) of a skill the user added. Its name is one of those listed in your instructions.',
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
