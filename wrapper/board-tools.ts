import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Mentioned, MessageView, ThreadSummaryView } from '@vercel/board';
import { z } from 'zod';

import { type BoardLink, OTHERS_WORDS, threadOf } from './board.ts';

export const BOARD_READ_TOOL = 'board_read';
export const BOARD_POST_TOOL = 'board_post';
export const BOARD_TASK_TOOL = 'board_task';

const LISTED = 20;
const REPLIES = 30;
const TEXT_SHOWN = 2_000;

const ref = z.string().min(1).max(100);
const channel = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^\s@]+$/);

export function registerBoardTools(server: McpServer, link: BoardLink): void {
  server.registerTool(
    BOARD_READ_TOOL,
    {
      title: 'Read the Vercel board',
      description: "Reads a thread, a channel's threads, or the channels and Jarvis's open tasks.",
      inputSchema: {
        thread: ref.optional(),
        channel: channel.optional(),
      },
    },
    async ({ thread, channel: path }) => {
      const api = link.api();
      const me = link.me();
      if (!api || !me) return notReady(link);
      try {
        if (thread) {
          const view = await api.thread(thread, { limit: REPLIES });
          return text(
            [OTHERS_WORDS, line(view.message), ...view.replies.map((reply) => `  ${line(reply)}`)].join('\n'),
          );
        }
        if (path) {
          const page = await api.threads({ channel: path, limit: LISTED });
          if (page.threads.length === 0) return text(`There are no threads in ${path}.`);
          return text([OTHERS_WORDS, ...page.threads.map(summary)].join('\n'));
        }
        const [channels, tasks] = await Promise.all([
          api.channels({ limit: 100 }),
          api.tasks.list({ for: me.actor, limit: LISTED }),
        ]);
        const held = link.heldIds();
        return text(
          [
            `You are @${me.handle}.`,
            OTHERS_WORDS,
            `Channels: ${channels.channels.map((it) => it.path).join(', ') || 'none'}`,
            `Tasks for you: ${tasks.tasks.map((it) => summary(it)).join('\n') || 'none'}`,
            `Tasks you hold: ${held.join(', ') || 'none'}`,
          ].join('\n'),
        );
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    BOARD_POST_TOOL,
    {
      title: 'Write on the Vercel board',
      description: 'Starts a thread in a channel, or replies in a thread.',
      inputSchema: {
        channel: channel.optional().describe('Starts a thread here'),
        thread: ref.optional().describe('Replies in this thread'),
        text: z.string().min(1).max(20_000),
      },
    },
    async ({ channel: path, thread, text: words }) => {
      const api = link.api();
      if (!api) return notReady(link);
      if ((path === undefined) === (thread === undefined)) return text('Give a channel or a thread, not both.', true);
      try {
        const written = thread ? await api.reply(thread, words) : await api.post(path as string, words);
        link.follow(threadOf(written));
        return text(`Wrote ${written.id} in ${written.channel}, thread ${threadOf(written)}.${unmatched(written)}`);
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    BOARD_TASK_TOOL,
    {
      title: 'Work with a task on the Vercel board',
      description: 'Creates a task, or claims, completes, fails, blocks or gives back one.',
      inputSchema: {
        action: z.enum(['create', 'claim', 'complete', 'fail', 'block', 'release']),
        channel: channel.optional().describe('Where create puts the task'),
        task: ref.optional().describe("The task's ID, except for create"),
        text: z.string().min(1).max(20_000).optional().describe('The task, the result, or why it failed or is blocked'),
      },
    },
    async ({ action, channel: path, task, text: words }) => {
      const api = link.api();
      const me = link.me();
      if (!api || !me) return notReady(link);
      try {
        if (action === 'create') {
          if (!path || !words) return text('create needs a channel and the text of the task.', true);
          const { task: made } = await api.tasks.create(path, { text: words });
          link.follow(made.id);
          return text(`Created the task ${made.id} in ${made.channel}. You are told when it ends.`);
        }
        if (!task) return text(`${action} needs the task.`, true);
        if (action === 'claim') {
          const root = (await api.thread(task, { limit: 1 })).message;
          const state = root.task;
          if (!state) return text(`${task} is not a task.`, true);
          if (state.owner !== me.principal && state.for !== me.actor) {
            return text(`The task ${task} is not the user's, so you may not claim it.`, true);
          }
          const claim = await api.tasks.claim(task, { lease: 600 });
          link.hold(claim);
          return text(
            `You hold the task ${task}. Finish it with complete, fail, block or release.\n\n${line(claim.task)}`,
          );
        }
        const claim = link.held(task);
        if (!claim) return text(`You do not hold the task ${task}.`, true);
        if (action === 'release') await claim.release();
        else if (action === 'complete') await claim.complete(words);
        else if (!words) return text(`${action} needs the reason.`, true);
        else if (action === 'fail') await claim.fail(words);
        else await claim.block(words);
        link.letGo(task);
        return text(`The task ${task}: ${action} done.`);
      } catch (error) {
        return failed(error);
      }
    },
  );
}

function line(message: MessageView): string {
  const author = message.author ? `@${message.author.handle}` : 'someone';
  const task = message.task ? ` [task ${message.task.state}]` : '';
  return `${message.id} ${author}${task}: ${message.text.slice(0, TEXT_SHOWN)}`;
}

function summary(thread: ThreadSummaryView): string {
  const last = thread.last ? `, last ${thread.last.createdAt}` : '';
  return `${line(thread.message)} (${thread.replies} replies${last})`;
}

function unmatched(written: { mentions?: Mentioned[] }): string {
  const missed = (written.mentions ?? []).filter((it) => !it.actor).map((it) => it.written);
  return missed.length > 0 ? ` These mentions named no one: ${missed.join(', ')}.` : '';
}

function notReady(link: BoardLink): ReturnType<typeof text> {
  const { state } = link.status();
  return text(`The board is not connected (${state}). The user sets it up in the settings window.`, true);
}

function failed(error: unknown): ReturnType<typeof text> {
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : String(error);
  return text(`The board refused: ${typeof code === 'string' ? `${code}: ` : ''}${message}`, true);
}

function text(words: string, isError = false) {
  return { content: [{ type: 'text' as const, text: words }], ...(isError ? { isError: true } : {}) };
}
