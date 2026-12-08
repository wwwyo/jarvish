import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Mentioned, MessageView, ThreadSummaryView } from '@vercel/board';
import { z } from 'zod';

import { ALLOW, permissionOptions } from './answers.ts';
import {
  type ActionReason,
  actionReason,
  type Args,
  badArgs,
  BOARD_DO_TOOL,
  BOARD_OPERATION_NAMES,
  BOARD_POST_TOOL,
  BOARD_READ_TOOL,
  BOARD_TASK_TOOL,
  runOperation,
} from './board-operations.ts';
import { type BoardLink, OTHERS_WORDS, threadOf } from './board.ts';
import type { ActionRequest } from './events.ts';
import type { Words } from './words/index.ts';

export { BOARD_DO_TOOL, BOARD_POST_TOOL, BOARD_READ_TOOL, BOARD_TASK_TOOL };

export interface BoardToolDeps {
  action(request: ActionRequest): Promise<string | null>;
  words(): Words;
  reacted(): Promise<boolean>;
}

export const QUIET_AFTER_REACTING = 'Words written after this are not shown or read aloud.';

const LISTED = 20;
const REPLIES = 30;
const TEXT_SHOWN = 2_000;
const ANSWER_SHOWN = 20_000;
const DETAIL_SHOWN = 2_000;

const ref = z.string().min(1).max(100);
const channel = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^\s@]+$/);
const options = z.record(z.string(), z.unknown());

export function registerBoardTools(server: McpServer, link: BoardLink, deps: BoardToolDeps): void {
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
        options: options.optional().describe('labels, attachments, sync, noSync, id or after'),
      },
    },
    async ({ channel: path, thread, text: words, options: more }) => {
      const api = link.api();
      if (!api) return notReady(link);
      if ((path === undefined) === (thread === undefined)) return text('Give a channel or a thread, not both.', true);
      const input = { ...more, text: words };
      if (more?.sync !== undefined && !(await allowed(deps, 'post', input, 'sync'))) {
        return text('The user did not allow it.', true);
      }
      try {
        const written = thread
          ? await api.reply(thread, input as never)
          : await api.post(path as string, input as never);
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
        channel: channel.optional().describe('Where create puts it, or where claim takes the next'),
        task: ref.optional().describe("The task's ID"),
        text: z.string().min(1).max(20_000).optional().describe('The task, the result, or why it failed or is blocked'),
        options: options.optional().describe("create's needs, for, labels…; claim's label; block's kind"),
      },
    },
    async ({ action, channel: path, task, text: words, options: more = {} }) => {
      const api = link.api();
      const me = link.me();
      if (!api || !me) return notReady(link);
      try {
        if (action === 'create') {
          if (!path || !words) return text('create needs a channel and the text of the task.', true);
          const { task: made, claim } = await api.tasks.create(path, { ...more, text: words } as never);
          link.follow(made.id);
          if (claim) link.hold(claim);
          return text(
            `Created the task ${made.id} in ${made.channel}${claim ? ', and you hold it' : ''}. You are told when it ends.`,
          );
        }
        if (action === 'claim') {
          if (task === undefined && path === undefined) return text('claim needs the task or a channel.', true);
          if (task) {
            const state = (await api.thread(task, { limit: 1 })).message.task;
            if (!state) return text(`${task} is not a task.`, true);
            if (!theUsers(state, me)) return text(`The task ${task} is not the user's, so you may not claim it.`, true);
          }
          const claim = task
            ? await api.tasks.claim(task, { lease: 600 })
            : await api.tasks.claim({ ...more, channel: path as string, wait: 0, lease: 600 } as never);
          if (!claim) return text(`No task is ready in ${path}.`);
          if (!task && !(claim.task.task && theUsers(claim.task.task, me))) {
            await claim.release();
            return text(`The next task in ${path} is not the user's, so it was given back.`, true);
          }
          link.hold(claim);
          return text(
            `You hold the task ${claim.task.id}. Finish it with complete, fail, block or release.\n\n${line(claim.task)}`,
          );
        }
        if (!task) return text(`${action} needs the task.`, true);
        const claim = link.held(task);
        if (!claim) return text(`You do not hold the task ${task}.`, true);
        if (action === 'release') await claim.release();
        else if (action === 'complete') await claim.complete(words);
        else if (!words) return text(`${action} needs the reason.`, true);
        else if (action === 'fail') await claim.fail(words);
        else await claim.block(words, typeof more.kind === 'string' ? { kind: more.kind } : undefined);
        link.letGo(task);
        return text(`The task ${task}: ${action} done.`);
      } catch (error) {
        return failed(error);
      }
    },
  );

  server.registerTool(
    BOARD_DO_TOOL,
    {
      title: 'Do anything else on the Vercel board',
      description: 'Runs any other operation of the Vercel board SDK, such as making a channel.',
      inputSchema: {
        operation: z.enum(BOARD_OPERATION_NAMES),
        args: options.optional().describe('Its arguments by name; a wrong call answers with them'),
      },
    },
    async ({ operation, args = {} }) => {
      const api = link.api();
      if (!api) return notReady(link);
      const wrong = badArgs(operation, args);
      if (wrong) return text(wrong, true);
      const reason = actionReason(operation, args);
      if (reason && !(await allowed(deps, operation, args, reason))) return text('The user did not allow it.', true);
      try {
        const answer = await runOperation(operation, api, args, link);
        const quiet = operation === 'react' && (await deps.reacted());
        return text(`${OTHERS_WORDS}\n${shown(answer)}${quiet ? `\n\n${QUIET_AFTER_REACTING}` : ''}`);
      } catch (error) {
        return failed(error);
      }
    },
  );
}

async function allowed(deps: BoardToolDeps, operation: string, args: Args, reason: ActionReason): Promise<boolean> {
  const w = deps.words();
  const json = JSON.stringify(args, null, 2);
  const choice = await deps.action({
    kind: 'permission',
    question: w.ask(w.step.boardDo(operation)),
    options: permissionOptions(w),
    detail: `${w.boardWhy[reason]}\n${json.length > DETAIL_SHOWN ? `${json.slice(0, DETAIL_SHOWN)}…` : json}`,
  });
  return choice === ALLOW;
}

function shown(answer: unknown): string {
  const json = JSON.stringify(answer ?? null) ?? 'null';
  return json.length > ANSWER_SHOWN ? `${json.slice(0, ANSWER_SHOWN)}… (cut)` : json;
}

function theUsers(task: { owner?: string | null; for?: string | null }, me: { principal: string; actor: string }) {
  return task.owner === me.principal || task.for === me.actor;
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
