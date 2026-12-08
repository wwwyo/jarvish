import { randomBytes } from 'node:crypto';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Hono } from 'hono';
import { z } from 'zod';

import {
  latestDue,
  nextDue,
  type Schedule,
  SCHEDULE_ID,
  type ScheduleView,
  type ScheduleWhen,
  TIME,
  type Weekday,
} from '../src/schedule.ts';
import type { Work } from '../src/work.ts';
import type { Words } from './words/index.ts';

export type { Schedule, ScheduleView, ScheduleWhen } from '../src/schedule.ts';

const CHECK_MS = 30_000;
const LATE_MS = 2 * 60_000;
const MAX_PROMPT = 20_000;

const when = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('once'), at: z.string().min(1).max(40) }),
  z.object({
    kind: z.literal('weekly'),
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    time: z.string().regex(TIME),
  }),
]);

const kept = z.object({
  id: z.string().regex(SCHEDULE_ID),
  name: z.string(),
  when,
  prompt: z.string(),
  on: z.boolean(),
  createdAt: z.string(),
  handledUntil: z.string(),
  lastRun: z.string().nullable(),
});

export const scheduleInput = z.object({
  name: z.string().trim().min(1).max(80),
  when,
  prompt: z.string().trim().min(1).max(MAX_PROMPT),
  on: z.boolean().optional(),
});

export const scheduleChange = scheduleInput.partial();

export type ScheduleInput = z.infer<typeof scheduleInput>;
export type ScheduleChange = z.infer<typeof scheduleChange>;

export interface ScheduleStore {
  schedules(): unknown[];
  keepSchedule(id: string, schedule: unknown): void;
  removeSchedule(id: string): boolean;
}

export type ScheduleRun = (schedule: Schedule, due: Date, now: Date) => void;

export class ScheduleError extends Error {}

export class Schedules {
  readonly #store: ScheduleStore;
  readonly #run: ScheduleRun;
  readonly #now: () => Date;
  readonly #items = new Map<string, Schedule>();
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(options: { store: ScheduleStore; run: ScheduleRun; now?: () => Date }) {
    this.#store = options.store;
    this.#run = options.run;
    this.#now = options.now ?? (() => new Date());
    for (const row of this.#store.schedules()) {
      const schedule = kept.safeParse(row);
      if (schedule.success) this.#items.set(schedule.data.id, schedule.data as Schedule);
    }
  }

  start(): void {
    if (this.#timer) return;
    this.check();
    this.#timer = setInterval(() => this.check(), CHECK_MS);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  list(): ScheduleView[] {
    const now = this.#now();
    return [...this.#items.values()]
      .map((schedule) => ({
        ...schedule,
        next: schedule.on ? (nextDue(schedule.when, now)?.toISOString() ?? null) : null,
      }))
      .toSorted((a, b) => (a.next ?? '￿').localeCompare(b.next ?? '￿') || a.name.localeCompare(b.name));
  }

  get(id: string): Schedule | null {
    return this.#items.get(id) ?? null;
  }

  add(input: ScheduleInput): Schedule {
    const now = this.#now();
    const schedule: Schedule = {
      id: `s-${randomBytes(4).toString('hex')}`,
      name: input.name,
      when: this.#when(input.when, now),
      prompt: input.prompt,
      on: input.on ?? true,
      createdAt: now.toISOString(),
      handledUntil: now.toISOString(),
      lastRun: null,
    };
    this.#keep(schedule);
    return schedule;
  }

  change(id: string, input: ScheduleChange): Schedule | null {
    const before = this.#items.get(id);
    if (!before) return null;
    const now = this.#now();
    const moved = input.when !== undefined && !sameWhen(input.when, before.when);
    const rearmed = moved || (input.on === true && !before.on);
    const schedule: Schedule = {
      ...before,
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
      ...(input.on === undefined ? {} : { on: input.on }),
      ...(moved && input.when ? { when: this.#when(input.when, now) } : {}),
      ...(rearmed ? { handledUntil: now.toISOString() } : {}),
    };
    this.#keep(schedule);
    return schedule;
  }

  remove(id: string): boolean {
    this.#items.delete(id);
    return this.#store.removeSchedule(id);
  }

  check(): void {
    const now = this.#now();
    for (const schedule of this.#items.values()) {
      if (!schedule.on) continue;
      const due = latestDue(schedule.when, new Date(schedule.handledUntil), now);
      if (!due) continue;
      const ran: Schedule = {
        ...schedule,
        handledUntil: now.toISOString(),
        lastRun: now.toISOString(),
        on: schedule.when.kind === 'weekly',
      };
      this.#keep(ran);
      try {
        this.#run(ran, due, now);
      } catch (error) {
        console.error(`[jarvis] the schedule ${schedule.id} could not run:`, error);
      }
    }
  }

  #when(input: z.infer<typeof when>, now: Date): ScheduleWhen {
    if (input.kind === 'weekly') {
      return {
        kind: 'weekly',
        days: [...new Set(input.days)].toSorted((a, b) => a - b) as Weekday[],
        time: input.time,
      };
    }
    const at = new Date(input.at);
    if (Number.isNaN(at.getTime())) throw new ScheduleError(`not a date and time: ${input.at}`);
    if (at <= now) throw new ScheduleError(`${localStamp(at)} has already passed`);
    return { kind: 'once', at: at.toISOString() };
  }

  #keep(schedule: Schedule): void {
    this.#items.set(schedule.id, schedule);
    this.#store.keepSchedule(schedule.id, schedule);
  }
}

function sameWhen(input: z.infer<typeof when>, kept: ScheduleWhen): boolean {
  if (input.kind === 'once' || kept.kind === 'once') {
    return input.kind === 'once' && kept.kind === 'once' && new Date(input.at).getTime() === Date.parse(kept.at);
  }
  const days = [...new Set(input.days)].toSorted((a, b) => a - b);
  return input.time === kept.time && days.join() === kept.days.join();
}

export function localStamp(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

const LISTED_PROMPT = 300;

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function whenWords(schedule: ScheduleWhen): string {
  if (schedule.kind === 'once') return `once at ${localStamp(new Date(schedule.at))}`;
  const days = schedule.days.length === 7 ? 'every day' : schedule.days.map((day) => DAY_NAMES[day]).join(', ');
  return `${days} at ${schedule.time}`;
}

export function scheduleLine(schedule: ScheduleView, whole = false): string {
  const next = schedule.next ? `, next ${localStamp(new Date(schedule.next))}` : '';
  const state = schedule.on ? 'on' : 'off';
  const prompt =
    whole || schedule.prompt.length <= LISTED_PROMPT
      ? schedule.prompt
      : `${schedule.prompt.slice(0, LISTED_PROMPT)}… (schedule_read)`;
  return `- ${schedule.id} ${JSON.stringify(schedule.name)} (${state}; ${whenWords(schedule.when)}${next}): ${prompt}`;
}

export function scheduledTask(schedule: Schedule, due: Date, now: Date): string {
  const late =
    now.getTime() - due.getTime() > LATE_MS
      ? `, starting late at ${localStamp(now)} because the Mac was asleep or Jarvis was off`
      : '';
  return `The scheduled run ${JSON.stringify(schedule.name)}, due at ${localStamp(due)}${late}. Its prompt:\n\n${schedule.prompt}`;
}

export function scheduledReport(work: Pick<Work, 'state' | 'report'>, words: Words['scheduled']): string {
  const report = work.report.trim() || words.noReport;
  if (work.state === 'failed') return `${words.failed}\n\n${report}`;
  if (work.state === 'stopped') return `${words.stopped}\n\n${report}`;
  return report;
}

const whenHint = 'once at local YYYY-MM-DDTHH:MM, or weekly: days 0=Sun, HH:MM';

export function registerScheduleTools(server: McpServer, schedules: Schedules): void {
  const id = z.string().regex(SCHEDULE_ID);

  server.registerTool(
    'schedule_list',
    {
      title: "List the user's schedules",
      description: 'Lists the scheduled runs: name, when, next run, on or off, prompt.',
      inputSchema: {},
    },
    async () => {
      const all = schedules.list();
      return text(
        all.length === 0 ? 'There are no schedules.' : all.map((schedule) => scheduleLine(schedule)).join('\n'),
      );
    },
  );

  server.registerTool(
    'schedule_read',
    {
      title: 'Read one schedule',
      description: 'Reads one schedule with its whole prompt.',
      inputSchema: { id },
    },
    async ({ id: scheduleId }) => {
      const view = schedules.list().find((it) => it.id === scheduleId);
      return view ? text(scheduleLine(view, true)) : text(`There is no schedule ${scheduleId}.`, true);
    },
  );

  server.registerTool(
    'schedule_add',
    {
      title: 'Add a schedule',
      description: 'Adds a run of a prompt once or every week; its result goes to the inbox.',
      inputSchema: {
        name: z.string().min(1).max(80).describe('A few words the user knows it by'),
        when: when.describe(whenHint),
        prompt: z.string().min(1).max(MAX_PROMPT).describe('Everything the run needs, since it sees nothing else'),
        on: z.boolean().optional(),
      },
    },
    async (input) => {
      try {
        const schedule = schedules.add(input);
        const next = nextDue(schedule.when, new Date());
        return text(`Added ${schedule.id}${next ? `; it runs first at ${localStamp(next)}` : ''}.`);
      } catch (error) {
        if (error instanceof ScheduleError) return text(error.message, true);
        throw error;
      }
    },
  );

  server.registerTool(
    'schedule_change',
    {
      title: 'Change a schedule',
      description: 'Changes the name, time, prompt of a schedule, or turns it on or off.',
      inputSchema: {
        id,
        name: z.string().min(1).max(80).optional(),
        when: when.optional().describe(whenHint),
        prompt: z.string().min(1).max(MAX_PROMPT).optional(),
        on: z.boolean().optional(),
      },
    },
    async ({ id: scheduleId, ...input }) => {
      try {
        const schedule = schedules.change(scheduleId, input);
        if (!schedule) return text(`There is no schedule ${scheduleId}.`, true);
        const view = schedules.list().find((it) => it.id === scheduleId);
        return text(`Changed it: ${view ? scheduleLine(view) : scheduleId}`);
      } catch (error) {
        if (error instanceof ScheduleError) return text(error.message, true);
        throw error;
      }
    },
  );

  server.registerTool(
    'schedule_remove',
    {
      title: 'Remove a schedule',
      description: 'Removes a schedule.',
      inputSchema: { id },
    },
    async ({ id: scheduleId }) =>
      schedules.remove(scheduleId) ? text(`Removed ${scheduleId}.`) : text(`There is no schedule ${scheduleId}.`, true),
  );
}

export function scheduleRoutes(schedules: Schedules): Hono {
  const app = new Hono();
  app.get('/', (c) => c.json({ schedules: schedules.list() }));
  app.post('/', async (c) => {
    const body = scheduleInput.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad body' }, 400);
    try {
      return c.json({ schedule: schedules.add(body.data) }, 201);
    } catch (error) {
      if (error instanceof ScheduleError) return c.json({ error: error.message }, 422);
      throw error;
    }
  });
  app.put('/:id', async (c) => {
    const scheduleId = c.req.param('id');
    if (!SCHEDULE_ID.test(scheduleId)) return c.json({ error: 'bad id' }, 400);
    const body = scheduleChange.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad body' }, 400);
    try {
      const schedule = schedules.change(scheduleId, body.data);
      return schedule ? c.json({ schedule }) : c.json({ error: 'not found' }, 404);
    } catch (error) {
      if (error instanceof ScheduleError) return c.json({ error: error.message }, 422);
      throw error;
    }
  });
  app.delete('/:id', (c) => {
    const scheduleId = c.req.param('id');
    if (!SCHEDULE_ID.test(scheduleId)) return c.json({ error: 'bad id' }, 400);
    return schedules.remove(scheduleId) ? c.json({ ok: true }) : c.json({ error: 'not found' }, 404);
  });
  return app;
}

function text(words: string, isError = false) {
  return { content: [{ type: 'text' as const, text: words }], ...(isError ? { isError: true } : {}) };
}
