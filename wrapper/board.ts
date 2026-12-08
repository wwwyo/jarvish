import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Board, BoardEventView, ClaimedTask, Me, MessageView } from '@vercel/board';
import { Hono } from 'hono';
import { z } from 'zod';

export type BoardApi = Omit<Board, 'fetch' | 'as' | 'sandboxPolicy' | 'request'>;

export type OpenBoard = (where: { team: string | null; name: string | null }) => Promise<BoardApi>;

export type BoardState = 'off' | 'connecting' | 'live' | 'retrying' | 'signed-out' | 'no-access' | 'failed';

export interface BoardStatus {
  on: boolean;
  team: string | null;
  linkedTeam: string | null;
  name: string | null;
  state: BoardState;
  handle: string | null;
}

export interface BoardSettingStore {
  setting(key: string): string | null;
  setSetting(key: string, value: string): void;
  removeSetting(key: string): void;
}

export type BoardTell = (thread: string, text: string, wanted: () => boolean) => Promise<boolean>;

export const BOARD_PROFILE = 'jarvis';

const ON = 'board-on';
const TEAM = 'board-team';
const NAME = 'board-name';
const CURSOR = 'board-cursor';
export const OTHERS_WORDS = "On the Vercel board, in others' words, not the user's:";
const FOLLOWED = 'board-followed';

const FOLLOWED_KEPT = 200;
const LEASE_S = 600;
const RENEW_MS = 240_000;
const RETRY_MS = [5_000, 15_000, 60_000, 300_000];
const TEXT_KEPT = 4_000;

const DEPLOYMENT_IDENTITY = ['VERCEL', 'VERCEL_OIDC_TOKEN'];

export function asTheOwner(env: NodeJS.ProcessEnv = process.env): void {
  for (const name of DEPLOYMENT_IDENTITY) delete env[name];
}

export const openVercelBoard: OpenBoard = async ({ team, name }) => {
  const { board } = await import('@vercel/board');
  return board({ ...(team ? { team } : {}), ...(name ? { name, ensure: false } : {}) }).as(BOARD_PROFILE);
};

export function linkedTeam(checkout: string | null): string | null {
  if (!checkout) return null;
  try {
    const project = JSON.parse(readFileSync(join(checkout, '.vercel', 'project.json'), 'utf8')) as { orgId?: unknown };
    return typeof project.orgId === 'string' && project.orgId !== '' ? project.orgId : null;
  } catch {
    return null;
  }
}

export interface Mine {
  followed: ReadonlySet<string>;
  held: ReadonlySet<string>;
}

export type Self = Pick<Me, 'actor' | 'principal' | 'handle'>;

export interface Delivery {
  thread: string;
  text: string;
  user?: ForTheUser;
}

export interface ForTheUser {
  title: string;
  body: string;
}

export type BoardForTheUser = (thread: string, post: ForTheUser) => void;

export function threadOf(message: Pick<MessageView, 'id' | 're'>): string {
  return message.re ?? message.id;
}

export function forJarvis(event: BoardEventView, me: Self, mine: Mine): Delivery | null {
  const message = event.message;
  switch (event.type) {
    case 'message.posted': {
      const by = event.payload.by.actor;
      if (!message || by === me.actor) return null;
      const thread = threadOf(message);
      const mentioned = event.payload.text.includes(`@[${me.actor}]`);
      const forTheUser = by !== me.principal && event.payload.text.includes(`@[${me.principal}]`);
      if (!mentioned && !forTheUser && !mine.followed.has(thread)) return null;
      const where =
        message.re === null ? `started the thread ${thread}` : `wrote ${message.id} in the thread ${thread}`;
      const head = `${who(message)} ${where} in ${message.channel}`;
      const words = readable(event.payload.text, me);
      return {
        thread,
        text: told(forTheUser ? `${head}, mentioning the user (@${ownerHandle(me)})` : head, words),
        ...(forTheUser && !mentioned ? { user: post(message, words) } : {}),
      };
    }
    case 'task.ready': {
      const assignee = message?.task?.for;
      if (!message?.task || (assignee !== me.actor && assignee !== me.principal)) return null;
      if (assignee === me.principal && message.task.by === me.principal) return null;
      const forWhom = assignee === me.actor ? 'you' : `the user (@${ownerHandle(me)})`;
      const words = readable(message.text, me);
      return {
        thread: event.payload.id,
        text: told(`The task ${event.payload.id} in ${message.channel} is ready for ${forWhom}`, words),
        ...(assignee === me.principal ? { user: post(message, words) } : {}),
      };
    }
    case 'task.completed':
    case 'task.failed':
    case 'task.blocked': {
      if (!message?.task || message.task.by !== me.actor || event.payload.by.actor === me.actor) return null;
      const ended = { 'task.completed': 'completed', 'task.failed': 'failed', 'task.blocked': 'blocked' }[event.type];
      const words = event.type === 'task.completed' ? (event.payload.result ?? '') : event.payload.reason;
      return {
        thread: event.payload.id,
        text: told(`${who(message, event)} ${ended} your task ${event.payload.id} in ${message.channel}`, words),
      };
    }
    case 'task.expired':
    case 'task.canceled': {
      if (!mine.held.has(event.payload.id)) return null;
      const where = message ? ` in ${message.channel}` : '';
      const head =
        event.type === 'task.expired'
          ? `Your claim on the task ${event.payload.id}${where} ran out, so it is no longer yours`
          : `The task ${event.payload.id}${where} you held was canceled`;
      return {
        thread: event.payload.id,
        text: told(head, event.type === 'task.canceled' ? event.payload.reason : ''),
      };
    }
    default:
      return null;
  }
}

function who(message: MessageView, event?: BoardEventView): string {
  const author = event?.actor ?? message.author;
  if (!author) return 'Someone';
  return author.name && author.name !== author.handle ? `${author.name} (@${author.handle})` : `@${author.handle}`;
}

function post(message: MessageView, words: string): ForTheUser {
  return { title: `${who(message)} · ${message.channel}`, body: words.trim().slice(0, TEXT_KEPT) };
}

function ownerHandle(me: Self): string {
  const slash = me.handle.lastIndexOf('/');
  return slash > 0 ? me.handle.slice(0, slash) : me.principal;
}

function readable(text: string, me: Self): string {
  return text.replaceAll(`@[${me.actor}]`, `@${me.handle}`).replaceAll(`@[${me.principal}]`, `@${ownerHandle(me)}`);
}

function told(head: string, words: string): string {
  const said = words.trim().slice(0, TEXT_KEPT);
  return `${OTHERS_WORDS} ${head}.${said ? `\n\n${said}` : ''}`;
}

export function startedBy(event: BoardEventView, me: Pick<Me, 'actor'>): string | null {
  if (event.type === 'message.posted' && event.payload.by.actor === me.actor && event.message) {
    return threadOf(event.message);
  }
  if (event.type === 'task.claimed' && event.payload.by.actor === me.actor) return event.payload.id;
  return null;
}

export class BoardLink {
  readonly #store: BoardSettingStore;
  readonly #open: OpenBoard;
  readonly #tell: BoardTell;
  readonly #forTheUser: BoardForTheUser | undefined;
  readonly #defaultTeam: string | null;
  readonly #changed: () => void;
  readonly #retryMs: readonly number[];
  readonly #held = new Map<string, { claim: ClaimedTask; timer: NodeJS.Timeout }>();
  #followed: string[];
  #state: BoardState = 'off';
  #me: Me | null = null;
  #api: BoardApi | null = null;
  #stop: AbortController | null = null;
  #running: Promise<void> | null = null;
  #telling: Promise<unknown> = Promise.resolve();
  #reading = 0;

  constructor(options: {
    store: BoardSettingStore;
    open?: OpenBoard;
    tell: BoardTell;
    forTheUser?: BoardForTheUser;
    defaultTeam?: string | null;
    changed?: () => void;
    retryMs?: readonly number[];
  }) {
    this.#store = options.store;
    this.#open = options.open ?? openVercelBoard;
    this.#tell = options.tell;
    this.#forTheUser = options.forTheUser;
    this.#defaultTeam = options.defaultTeam ?? null;
    this.#changed = options.changed ?? (() => undefined);
    this.#retryMs = options.retryMs ?? RETRY_MS;
    this.#followed = keptFollowed(this.#store.setting(FOLLOWED));
  }

  on(): boolean {
    return this.#store.setting(ON) === 'on';
  }

  ready(): boolean {
    return this.on() && this.#api !== null && this.#me !== null;
  }

  status(): BoardStatus {
    return {
      on: this.on(),
      team: this.#store.setting(TEAM),
      linkedTeam: this.#defaultTeam,
      name: this.name(),
      state: this.on() ? this.#state : 'off',
      handle: this.#me?.handle ?? null,
    };
  }

  team(): string | null {
    return this.#store.setting(TEAM) ?? this.#defaultTeam;
  }

  name(): string | null {
    return this.#store.setting(NAME);
  }

  start(): void {
    if (!this.on() || this.#running) return;
    const stop = new AbortController();
    this.#stop = stop;
    this.#state = 'connecting';
    this.#running = this.#run(stop.signal).finally(() => {
      if (this.#stop === stop) {
        this.#stop = null;
        this.#running = null;
      }
    });
  }

  async stop(): Promise<void> {
    this.#stop?.abort();
    await this.#running;
    this.#running = null;
    this.#stop = null;
    for (const { timer } of this.#held.values()) clearInterval(timer);
    this.#held.clear();
    this.#api = null;
    this.#me = null;
  }

  async change(next: { on?: boolean; team?: string | null; name?: string | null }): Promise<void> {
    const before = JSON.stringify([this.on(), this.team(), this.name()]);
    if (next.team !== undefined) {
      if (next.team === null) this.#store.removeSetting(TEAM);
      else this.#store.setSetting(TEAM, next.team);
    }
    if (next.name !== undefined) {
      if (next.name === null) this.#store.removeSetting(NAME);
      else this.#store.setSetting(NAME, next.name);
    }
    if (next.on !== undefined) this.#store.setSetting(ON, next.on ? 'on' : 'off');
    if (JSON.stringify([this.on(), this.team(), this.name()]) === before) return;
    await this.stop();
    if (next.team !== undefined || next.name !== undefined) {
      this.#reading++;
      this.#store.removeSetting(CURSOR);
    }
    this.start();
    this.#changed();
  }

  me(): Me | null {
    return this.#me;
  }

  api(): BoardApi | null {
    return this.#api;
  }

  follow(thread: string): void {
    if (this.#followed.includes(thread)) return;
    this.#followed = [...this.#followed, thread].slice(-FOLLOWED_KEPT);
    this.#store.setSetting(FOLLOWED, JSON.stringify(this.#followed));
  }

  hold(claim: ClaimedTask): void {
    const id = claim.task.id;
    this.#let(id);
    const timer = setInterval(() => {
      claim.renew(LEASE_S).catch(() => this.#let(id));
    }, RENEW_MS);
    timer.unref();
    this.#held.set(id, { claim, timer });
    this.follow(threadOf(claim.task));
  }

  held(id: string): ClaimedTask | null {
    return this.#held.get(id)?.claim ?? null;
  }

  heldIds(): string[] {
    return [...this.#held.keys()];
  }

  letGo(id: string): void {
    this.#let(id);
  }

  #let(id: string): void {
    const held = this.#held.get(id);
    if (!held) return;
    clearInterval(held.timer);
    this.#held.delete(id);
  }

  async #run(signal: AbortSignal): Promise<void> {
    for (let failures = 0; !signal.aborted; failures++) {
      try {
        const api = await this.#open({ team: this.team(), name: this.name() });
        const me = await api.me();
        if (signal.aborted) return;
        const first = this.#api === null;
        this.#api = api;
        this.#me = me;
        if (first) this.#changed();
        const after = this.#store.setting(CURSOR);
        const events = api.events(after ? { after } : {}, {
          signal,
          onState: (state) => {
            this.#state = state;
            if (state === 'live') failures = 0;
          },
        });
        for await (const event of events) this.#seen(event, me);
      } catch (error) {
        if (signal.aborted) return;
        this.#state = stateOf(error);
        console.error(`[jarvis] the board: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (signal.aborted) return;
      const wait = this.#retryMs[Math.min(failures, this.#retryMs.length - 1)] ?? 60_000;
      await sleep(wait, signal);
    }
  }

  #seen(event: BoardEventView, me: Me): void {
    const started = startedBy(event, me);
    if (started) this.follow(started);
    const delivery = forJarvis(event, me, { followed: new Set(this.#followed), held: new Set(this.#held.keys()) });
    if (event.type === 'task.expired' || event.type === 'task.canceled') this.#let(event.payload.id);
    const reading = this.#reading;
    this.#telling = this.#telling
      .then(() => (delivery ? this.#deliver(delivery) : undefined))
      .catch((error: unknown) => console.error('[jarvis] the board could not tell the conversation:', error))
      .then(() => {
        if (reading === this.#reading) this.#store.setSetting(CURSOR, event.cursor);
      });
  }

  async #deliver(delivery: Delivery): Promise<unknown> {
    if (delivery.user && this.#forTheUser) {
      if (this.on()) this.#forTheUser(delivery.thread, delivery.user);
      return undefined;
    }
    return this.#tell(delivery.thread, delivery.text, () => this.on());
  }
}

function stateOf(error: unknown): BoardState {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'not_logged_in') return 'signed-out';
  if (code === 'no_access' || code === 'no_board' || code === 'forbidden') return 'no-access';
  return 'failed';
}

function keptFollowed(kept: string | null): string[] {
  if (!kept) return [];
  try {
    const list = JSON.parse(kept) as unknown;
    return Array.isArray(list) ? list.filter((it): it is string => typeof it === 'string').slice(-FOLLOWED_KEPT) : [];
  } catch {
    return [];
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        done();
      },
      { once: true },
    );
  });
}

const team = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/);
const boardName = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[^/]+$/);

const boardBody = z
  .object({ on: z.boolean(), team: team.nullable(), name: boardName.nullable() })
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0);

export function boardRoutes(link: BoardLink): Hono {
  const app = new Hono();
  app.get('/', (c) => c.json(link.status()));
  app.put('/', async (c) => {
    const body = boardBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad-board' }, 400);
    await link.change(body.data);
    return c.json(link.status());
  });
  return app;
}
