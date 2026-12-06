import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { type Memory, MEMORY_MAX_CHARS, MemoryError } from './memory.ts';
import { RgUsageError } from './rg.ts';

export const MEMORY_SEARCH_TOOL = 'memory_search';
export const MEMORY_READ_TOOL = 'memory_read';
export const MEMORY_EDIT_TOOL = 'memory_edit';

export function registerMemoryTools(server: McpServer, memory: Memory): void {
  server.registerTool(
    MEMORY_SEARCH_TOOL,
    {
      title: "Search the user's long-term memory",
      description: "Searches the user's long-term memory (facts/, log/) with ripgrep's arguments.",
      inputSchema: { args: z.array(z.string().max(2_000)).min(1).max(40).describe('e.g. ["-i", "tomato"]') },
    },
    ({ args }) =>
      answer(() => {
        const result = memory.rg(args);
        memory.log({ kind: 'tool', tool: 'rg', args, files: result.files });
        return result.output || 'No match. Rephrase and search again.';
      }),
  );

  server.registerTool(
    MEMORY_READ_TOOL,
    {
      title: 'Read a memory file',
      description: 'Reads MEMORY.md, a fact (facts/<name>.md) or a day of the raw log (log/<day>.jsonl).',
      inputSchema: {
        path: z.string().min(1).max(300),
        offset: z.number().int().min(1).optional().describe('first line, from 1'),
        limit: z.number().int().min(1).max(2_000).optional(),
      },
    },
    ({ path, offset, limit }) =>
      answer(() => {
        const text = memory.read(path, offset, limit);
        memory.log({ kind: 'tool', tool: 'read', args: { path, offset, limit }, files: text === '' ? [] : [path] });
        return text;
      }),
  );

  server.registerTool(
    MEMORY_EDIT_TOOL,
    {
      title: 'Edit MEMORY.md',
      description: `Replaces old_string with new_string in MEMORY.md (at most ${MEMORY_MAX_CHARS} characters).`,
      inputSchema: {
        old_string: z.string().max(20_000).describe('empty appends new_string'),
        new_string: z.string().max(20_000),
        replace_all: z.boolean().optional(),
      },
    },
    ({ old_string, new_string, replace_all }) =>
      answer(() => {
        memory.edit('MEMORY.md', old_string, new_string, replace_all);
        memory.log({
          kind: 'tool',
          tool: 'edit',
          args: { file: 'MEMORY.md', old_string, new_string, replace_all },
          files: ['MEMORY.md'],
        });
        return 'Edited MEMORY.md. Dreaming turns it into facts.';
      }),
  );
}

function answer(run: () => string) {
  try {
    return { content: [{ type: 'text' as const, text: run() }] };
  } catch (error) {
    if (error instanceof MemoryError || error instanceof RgUsageError) {
      return { content: [{ type: 'text' as const, text: error.message }], isError: true };
    }
    throw error;
  }
}
