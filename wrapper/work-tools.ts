import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { Work } from '../src/work.ts';
import type { Works } from './work.ts';

export const WORK_START_TOOL = 'work_start';
export const WORK_SEND_TOOL = 'work_send';

const workId = z.string().regex(/^[0-9a-f]{8}$/);

export function registerWorkTools(server: McpServer, deps: { works: Works; conversationId: string }): void {
  const { works, conversationId } = deps;

  server.registerTool(
    WORK_START_TOOL,
    {
      title: 'Hand a task to its own work session',
      description: 'Starts a task in its own session, which works on while the conversation goes on.',
      inputSchema: {
        title: z.string().min(1).max(80).describe('A few words the user knows the task by'),
        task: z.string().min(1).max(20_000).describe('Everything the session needs, since it sees nothing else'),
      },
    },
    async ({ title, task }) => {
      const work = await works.start(conversationId, title, task);
      if (work.state === 'failed') return text(`The work ${work.id} could not start.`, true);
      return text(`Started the work ${work.id}. You are told when it ends; go on with the user meanwhile.`);
    },
  );

  server.registerTool(
    'work_list',
    {
      title: 'List the work sessions',
      description: "Lists this conversation's work: state, steps and the last step.",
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
      title: 'Read one work session',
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
    WORK_SEND_TOOL,
    {
      title: "Pass the user's words to a work session",
      description: 'Passes words to a session work; an ended one takes them up again.',
      inputSchema: { id: workId, text: z.string().min(1).max(20_000) },
    },
    async ({ id, text: words }) => {
      const sent = await works.send(conversationId, id, words);
      switch (sent) {
        case 'added':
          return text(`The work ${id} takes them in after its current step.`);
        case 'resumed':
          return text(`The work ${id} is going again. You are told when it ends.`);
        case 'failed':
          return text(`The work ${id} could not start again.`, true);
        case 'busy':
          return text(`The work ${id} is starting and cannot take words yet. Try again shortly.`, true);
        case 'unknown':
          return text(`There is no work ${id}.`, true);
        case 'no-words':
          return text(`The work ${id} is not a session and takes no words.`, true);
      }
    },
  );

  server.registerTool(
    'work_stop',
    {
      title: 'Stop a work session',
      description: 'Stops a running work.',
      inputSchema: { id: workId },
    },
    async ({ id }) => {
      switch (await works.stop(conversationId, id)) {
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
