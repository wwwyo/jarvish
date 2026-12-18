import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Work } from '@navie/shared/work.ts';
import { z } from 'zod';

import type { Works } from './work.ts';

const workId = z.string().regex(/^[0-9a-f]{8}$/);

export function registerWorkTools(server: McpServer, deps: { works: Works; conversationId: string }): void {
  const { works, conversationId } = deps;

  server.registerTool(
    'work_list',
    {
      title: 'List the work',
      description: "Lists this conversation's work (memory imports and dreaming): state, steps and the last step.",
      inputSchema: {},
    },
    async () => {
      const all = works.list(conversationId);
      if (all.length === 0) return text('There is no work.');
      return text(all.map((work) => line(work)).join('\n'));
    },
  );

  server.registerTool(
    'work_read',
    {
      title: 'Read one work',
      description: "Reads one work's state, steps and report.",
      inputSchema: { id: workId },
    },
    async ({ id }) => {
      const work = works.get(conversationId, id);
      if (!work) return text(`There is no work ${id}.`, true);
      const report = work.report ? `\n\nReport:\n${work.report}` : '';
      return text(`${line(work)}\nTask: ${work.task}${report}`);
    },
  );

  server.registerTool(
    'work_stop',
    {
      title: 'Stop a work',
      description: 'Stops a running work.',
      inputSchema: { id: workId },
    },
    async ({ id }) => {
      switch (works.stop(conversationId, id)) {
        case 'stopped':
          return text(`Stopped the work ${id}.`);
        case 'stopping':
          return text(`The work ${id} stops once the step it is on ends. You are not told; work_read shows it.`);
        case 'not-running':
          return text(`The work ${id} is not running.`, true);
      }
    },
  );
}

function line(work: Work): string {
  const last = work.lastStep ? `, last step: ${work.lastStep}` : '';
  const steps = work.total === null ? `${work.steps} steps` : `${work.steps} of ${work.total} steps`;
  return `${work.id} ${JSON.stringify(work.title)}: ${work.state}, ${steps}${last}`;
}

function text(words: string, isError = false) {
  return { content: [{ type: 'text' as const, text: words }], ...(isError ? { isError: true } : {}) };
}
