import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';

import type { Board, HeldTask } from '@vercel/board';

import type { BoardApi, BoardLink } from './board.ts';

export const BOARD_READ_TOOL = 'board_read';
export const BOARD_POST_TOOL = 'board_post';
export const BOARD_TASK_TOOL = 'board_task';
export const BOARD_DO_TOOL = 'board_do';

type AnyFunction = (...args: never[]) => unknown;
type MethodsOf<T> = { [K in keyof T & string]: T[K] extends AnyFunction ? K : never }[keyof T & string];

export type SdkOperation = MethodsOf<Board> | `tasks.${MethodsOf<Board['tasks']>}`;

export type ActionReason = 'removes' | 'access' | 'sync' | 'for-good' | 'local-file' | 'leases';

export type Args = Record<string, unknown>;

export interface Operation {
  params: readonly string[];
  action?: ActionReason | ((args: Args) => ActionReason | null);
  run?: (api: BoardApi, args: Args, link: BoardLink) => Promise<unknown>;
}

const NOT_A_TOOL = {
  request: "the raw HTTP API would go around each operation's checks and cards",
  fetch: "serves the board's HTTP API; Jarvis does not host a board",
  as: 'Jarvis acts only as its own profile',
  sandboxPolicy: 'hands the board to a Vercel Sandbox, which Jarvis does not run',
  events: 'the link to the board already follows them for Jarvis',
  'tasks.held': 'the link keeps the claims Jarvis holds',
} as const;

export const SDK_ELSEWHERE = {
  post: BOARD_POST_TOOL,
  reply: BOARD_POST_TOOL,
  'tasks.create': BOARD_TASK_TOOL,
  'tasks.claim': BOARD_TASK_TOOL,
  ...NOT_A_TOOL,
} as const satisfies Partial<Record<SdkOperation, string>>;

export const HELD_TASK_TOOL = {
  renew: 'the link renews every claim it holds',
  release: BOARD_TASK_TOOL,
  complete: BOARD_TASK_TOOL,
  fail: BOARD_TASK_TOOL,
  block: BOARD_TASK_TOOL,
} as const satisfies Record<keyof HeldTask, string>;

const WAIT_MAX_S = 30;
const FILE_MAX = 100 * 1024 * 1024;
const TEXT_SHOWN = 20_000;

export const BOARD_OPERATIONS = {
  discovery: { params: [] },
  me: { params: [] },
  channels: { params: ['query?'] },
  createChannel: {
    params: ['path', 'options?'],
    action: (args) => (optionsOf(args.options).private ? 'access' : null),
  },
  actors: { params: ['query?'] },
  channel: {
    params: ['name', 'query?'],
    run: (api, args) => api.channel(args.name as string).messages(args.query as never),
  },
  thread: { params: ['id', 'range?'] },
  posted: { params: ['id'] },
  threads: { params: ['query?'] },
  schedule: { params: ['target', 'input'] },
  schedules: { params: ['query?'] },
  cancelSchedule: { params: ['id'], action: 'removes' },
  'tasks.list': { params: ['query?'] },
  'tasks.createMany': {
    params: ['channel', 'tasks', 'opts?'],
    run: async (api, args, link) => {
      const made = await api.tasks.createMany(args.channel as string, args.tasks as never, args.opts as never);
      for (const task of made) link.follow(task.id);
      return made;
    },
  },
  'tasks.block': { params: ['id', 'reason', 'opts?'] },
  'tasks.unblock': { params: ['id'] },
  'tasks.reopen': { params: ['id'] },
  'tasks.assign': { params: ['id', 'actor'] },
  'tasks.needs': { params: ['id', 'needs'] },
  'tasks.cancel': { params: ['id', 'reason'], action: 'removes' },
  createGrant: { params: ['input', 'options?'], action: 'access' },
  createGrants: { params: ['inputs', 'options?'], action: 'access' },
  updateGrant: { params: ['id', 'change', 'options?'], action: 'access' },
  explain: { params: ['channel', 'principal?'] },
  grants: { params: [] },
  revokeGrant: { params: ['id', 'options?'], action: 'access' },
  schemas: { params: [] },
  schema: { params: ['id'] },
  createSchema: { params: ['input'], action: 'for-good' },
  upload: {
    params: ['path', 'name?', 'type?'],
    action: 'local-file',
    run: (api, args) => {
      const path = String(args.path);
      if (!isAbsolute(path)) throw new Error('path must be an absolute path on the Mac.');
      if (statSync(path).size > FILE_MAX) throw new Error('The file is over 100 MB.');
      return api.upload({
        data: new Uint8Array(readFileSync(path)),
        name: typeof args.name === 'string' ? args.name : basename(path),
        ...(typeof args.type === 'string' ? { type: args.type } : {}),
      });
    },
  },
  download: {
    params: ['id'],
    run: async (api, args) => {
      const id = String(args.id);
      const response = await api.download(id);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const dir = join(tmpdir(), 'jarvis-board');
      mkdirSync(dir, { recursive: true });
      const file = join(dir, id.replaceAll(/[^\w.-]/g, '_'));
      writeFileSync(file, bytes);
      const type = response.headers.get('content-type') ?? 'application/octet-stream';
      const readable = /^text\/|json|xml/.test(type) && bytes.length <= TEXT_SHOWN;
      return { saved: file, type, bytes: bytes.length, ...(readable ? { text: new TextDecoder().decode(bytes) } : {}) };
    },
  },
  edit: { params: ['id', 'text', 'opts?'] },
  delete: { params: ['id', 'opts?'], action: 'removes' },
  react: { params: ['id', 'emoji', 'opts?'] },
  label: { params: ['id', 'change'] },
  typing: { params: ['id', 'status?'] },
  sync: { params: ['id', 'target?'], action: (args) => (args.target === undefined ? null : 'sync') },
  linked: { params: ['url'] },
  inbox: { params: ['key', 'opts?'] },
  register: { params: ['input'], action: 'sync' },
  watchers: { params: [] },
  matches: {
    params: ['opts?'],
    action: 'leases',
    run: (api, args) => api.matches(capWait(optionsOf(args.opts))),
  },
  ack: { params: ['id', 'body'], action: 'sync' },
  readSource: { params: ['key', 'target', 'opts?'] },
  joinSource: { params: ['key', 'target'], action: 'sync' },
  poll: { params: ['query?'], run: (api, args) => api.poll(capWait(optionsOf(args.query)) as never) },
  syncImport: { params: ['body'], action: 'sync' },
  syncReceipt: { params: ['body'], action: 'sync' },
  syncThread: { params: ['thread'] },
  syncFind: { params: ['query'] },
  syncCopies: { params: ['messages'] },
  inboxPush: { params: ['key', 'events'], action: 'sync' },
  inboxNext: { params: ['key', 'opts?'], action: 'leases' },
  inboxAck: { params: ['key', 'id', 'body'], action: 'sync' },
  wait: {
    params: ['query?', 'opts?'],
    run: (api, args) =>
      api.wait(args.query as never, { timeout: Math.min(millis(optionsOf(args.opts).timeout), WAIT_MAX_S * 1000) }),
  },
} as const satisfies Record<Exclude<SdkOperation, keyof typeof SDK_ELSEWHERE>, Operation>;

export type BoardOperationName = keyof typeof BOARD_OPERATIONS;

export const BOARD_OPERATION_NAMES = Object.keys(BOARD_OPERATIONS) as [BoardOperationName, ...BoardOperationName[]];

export function operationOf(name: BoardOperationName): Operation {
  return BOARD_OPERATIONS[name];
}

export function signature(name: BoardOperationName): string {
  return `${name}(${operationOf(name).params.join(', ')})`;
}

export function badArgs(name: BoardOperationName, args: Args): string | null {
  const params = operationOf(name).params;
  const known = new Set(params.map((param) => param.replace(/\?$/, '')));
  const unknown = Object.keys(args).filter((key) => !known.has(key));
  const missing = params.filter((param) => !param.endsWith('?') && args[param] === undefined);
  if (unknown.length === 0 && missing.length === 0) return null;
  return `${name} takes ${signature(name)} as args by name${missing.length ? `; missing ${missing.join(', ')}` : ''}${unknown.length ? `; not ${unknown.join(', ')}` : ''}.`;
}

export function actionReason(name: BoardOperationName, args: Args): ActionReason | null {
  const action = operationOf(name).action;
  if (action === undefined) return null;
  return typeof action === 'function' ? action(args) : action;
}

export async function runOperation(
  name: BoardOperationName,
  api: BoardApi,
  args: Args,
  link: BoardLink,
): Promise<unknown> {
  const operation = operationOf(name);
  if (operation.run) return operation.run(api, args, link);
  const positional = operation.params.map((param) => args[param.replace(/\?$/, '')]);
  while (positional.length > 0 && positional.at(-1) === undefined) positional.pop();
  const [group, method] = name.includes('.') ? name.split('.') : [null, name];
  const owner = (group ? (api as unknown as Record<string, unknown>)[group] : api) as Record<string, unknown>;
  const call = owner[method as string] as (...given: unknown[]) => Promise<unknown>;
  return call.apply(owner, positional);
}

function optionsOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function capWait(options: Record<string, unknown>): Record<string, unknown> {
  const wait = typeof options.wait === 'number' ? Math.min(options.wait, WAIT_MAX_S) : undefined;
  return { ...options, ...(wait === undefined ? {} : { wait }) };
}

function millis(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const match = typeof value === 'string' ? /^(\d+)(ms|s|m|h)$/.exec(value.trim()) : null;
  if (!match) return WAIT_MAX_S * 1000;
  const unit = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 }[match[2] as 'ms' | 's' | 'm' | 'h'];
  return Number(match[1]) * unit;
}
