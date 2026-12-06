import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

import { z } from 'zod';

import type { JudgeRequest } from '../harness.ts';
import type { SettingStore } from '../setup.ts';
import { NoSuchSource, originOf, type SourceDocument, TooManyDocuments } from './documents.ts';
import {
  abortDream,
  applyDream,
  beginDream,
  beginImport,
  daysToDream,
  documentsToDream,
  type DreamStart,
  dreamStatus,
} from './dream.ts';
import { type Memory, MemoryError, PlanRefused } from './memory.ts';
import { Plan } from './plan.ts';

export type Judge = (request: JudgeRequest) => Promise<unknown>;

export const DREAM_HOURS = Array.from({ length: 24 }, (_, hour) => hour);
export const DEFAULT_DREAM_HOUR = 3;
const HOUR_KEY = 'memory-dream-hour';
const LAST_KEY = 'memory-dream-last';
const DIR_KEY = 'memory-dir';
const OFF = 'off';
const MINUTE_MS = 60 * 1000;

const { $schema: _, ...PLAN_SCHEMA } = z.toJSONSchema(Plan, { io: 'input' });

export type RefusedReason = 'not-absolute' | 'dreaming' | 'unusable' | 'missing' | 'too-many' | 'no-judge' | 'no-path';

interface Queued {
  document: SourceDocument;
  request: string | undefined;
}

export type AskedImport = { path: string } & ({ documents: number } | { error: RefusedReason });

const PATHS_INSTRUCTIONS =
  'The user asks to bring files or folders on their Mac into their memory. List every path they name, as absolute paths or paths under ~/. Name no path they did not.';
const PathsAnswer = z.strictObject({ paths: z.array(z.string().min(1).max(4_096)).max(20) });
const { $schema: __, ...PATHS_SCHEMA } = z.toJSONSchema(PathsAnswer, { io: 'input' });

export class Refused extends MemoryError {
  readonly reason: RefusedReason;
  constructor(reason: Refused['reason'], message: string) {
    super(message);
    this.reason = reason;
  }
}

export function keptMemoryDir(store: SettingStore): string | null {
  return store.setting(DIR_KEY);
}

export function fullPath(path: string): string {
  return path === '~' || path.startsWith('~/') ? join(homedir(), path.slice(1)) : path;
}

export interface DreamerOptions {
  memory: Memory;
  store: SettingStore;
  judge: Judge | undefined;
  now?: () => Date;
}

export interface DreamerStatus {
  hour: number | null;
  lastDream: string | null;
  importing: number;
  running: boolean;
}

export interface ImportStarted {
  origin: string;
  documents: number;
}

export class Dreamer {
  readonly #options: DreamerOptions;
  readonly #queue: Queued[] = [];
  #current: Queued | null = null;
  #wantDays = false;
  #running: Promise<void> | null = null;
  #timer: NodeJS.Timeout | undefined;

  constructor(options: DreamerOptions) {
    this.#options = options;
  }

  get judges(): boolean {
    return this.#options.judge !== undefined;
  }

  hour(): number | null {
    const raw = this.#options.store.setting(HOUR_KEY);
    if (raw === OFF) return null;
    const hour = Number(raw ?? DEFAULT_DREAM_HOUR);
    return DREAM_HOURS.includes(hour) ? hour : DEFAULT_DREAM_HOUR;
  }

  setHour(hour: number | null): void {
    if (hour !== null && !DREAM_HOURS.includes(hour)) throw new MemoryError(`no such hour: ${hour}`);
    this.#options.store.setSetting(HOUR_KEY, hour === null ? OFF : String(hour));
  }

  moveTo(path: string): void {
    const dir = fullPath(path.trim());
    if (!isAbsolute(dir)) throw new Refused('not-absolute', `not an absolute path: ${path}`);
    if (this.status().running || this.#queue.length > 0) {
      throw new Refused('dreaming', 'the memory is dreaming: move it once the dream ends');
    }
    try {
      this.#options.memory.moveTo(resolve(dir));
    } catch (error) {
      throw new Refused('unusable', `cannot keep the memory in ${dir}: ${(error as Error).message}`);
    }
    this.#options.store.setSetting(DIR_KEY, this.#options.memory.dir);
  }

  start(): void {
    if (!this.judges || this.#timer) return;
    if (this.#options.store.setting(LAST_KEY) === null)
      this.#options.store.setSetting(LAST_KEY, this.#now().toISOString());
    this.checkSchedule();
    this.#timer = setInterval(() => this.checkSchedule(), MINUTE_MS);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  checkSchedule(): void {
    const hour = this.hour();
    if (hour === null || !this.judges) return;
    const now = this.#now();
    const due = new Date(now);
    due.setHours(hour, 0, 0, 0);
    if (now < due) due.setDate(due.getDate() - 1);
    const last = Date.parse(this.#options.store.setting(LAST_KEY) ?? '');
    if (last >= due.getTime()) return;
    this.#options.store.setSetting(LAST_KEY, now.toISOString());
    void this.dream();
  }

  status(): DreamerStatus {
    const status = dreamStatus(this.#options.memory);
    return {
      hour: this.hour(),
      lastDream: status.last_dream,
      importing: this.#queue.length + (this.#current ? 1 : 0),
      running: this.#running !== null || status.running,
    };
  }

  dream(): Promise<void> {
    if (!this.judges) return Promise.resolve();
    this.#wantDays = true;
    return this.#run();
  }

  async bringInAsked(request: string): Promise<AskedImport[]> {
    const judge = this.#judge();
    const answer = PathsAnswer.safeParse(
      await judge({
        system: PATHS_INSTRUCTIONS,
        prompt: `${request}\n\nThe user's home folder is ${homedir()}.`,
        schema: PATHS_SCHEMA,
      }),
    );
    const paths = answer.success ? [...new Set(answer.data.paths)] : [];
    if (paths.length === 0) throw new Refused('no-path', `no path in: ${request}`);
    return paths.map((path) => {
      try {
        return { path, documents: this.bringIn(path, request).documents };
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        return { path, error: error.reason };
      }
    });
  }

  bringIn(path: string, request?: string): ImportStarted {
    this.#judge();
    const full = fullPath(path.trim());
    if (!isAbsolute(full)) throw new Refused('not-absolute', `not an absolute path: ${path}`);
    const from = resolve(full);
    const origin = originOf(from);
    const waiting = new Set(
      [...this.#queue, ...(this.#current ? [this.#current] : [])].map(({ document }) => document.name),
    );
    const documents = this.#documentsIn(origin, from).filter((doc) => !waiting.has(doc.name));
    this.#queue.push(...documents.map((document) => ({ document, request: request?.trim() || undefined })));
    if (documents.length > 0) void this.#run();
    return { origin, documents: documents.length };
  }

  #judge(): Judge {
    const { judge } = this.#options;
    if (!judge)
      throw new Refused('no-judge', 'Bringing documents in needs dreaming, which runs only with Claude Code.');
    return judge;
  }

  #documentsIn(origin: string, from: string): SourceDocument[] {
    try {
      return documentsToDream(this.#options.memory, [{ origin, from }]);
    } catch (error) {
      if (error instanceof NoSuchSource) throw new Refused('missing', error.message);
      if (error instanceof TooManyDocuments) throw new Refused('too-many', error.message);
      throw error;
    }
  }

  #now(): Date {
    return this.#options.now?.() ?? new Date();
  }

  #run(): Promise<void> {
    if (this.#running) return this.#running;
    this.#running = (async () => {
      while (this.#wantDays || this.#queue.length > 0) {
        if (this.#wantDays) {
          this.#wantDays = false;
          try {
            await this.#dreamDays();
          } catch (error) {
            console.error(`[jarvis] memory: dreaming stopped: ${(error as Error).message}`);
          }
        }
        const queued = this.#queue.shift();
        if (queued) await this.#dreamDocument(queued);
      }
    })().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  async #dreamDays(): Promise<void> {
    const { memory } = this.#options;
    for (const seen = new Set<string>(); ;) {
      const day = daysToDream(memory)[0];
      if (day === undefined) return;
      if (seen.has(day)) throw new MemoryError(`${day} is still waiting after it was dreamed`);
      seen.add(day);
      await this.#dreamOne(beginDream(memory));
    }
  }

  async #dreamDocument(queued: Queued): Promise<void> {
    const { document, request } = queued;
    this.#current = queued;
    try {
      await this.#dreamOne(beginImport(this.#options.memory, document), request);
    } catch (error) {
      if (error instanceof PlanRefused) {
        console.error(`[jarvis] memory: dreaming gave up on ${document.name} for now`);
      } else {
        console.error(`[jarvis] memory: bringing in stopped at ${document.name}: ${(error as Error).message}`);
        this.#queue.length = 0;
      }
    } finally {
      this.#current = null;
    }
  }

  async #dreamOne(start: DreamStart, request?: string): Promise<void> {
    const { memory } = this.#options;
    const judge = this.#options.judge as Judge;
    const what = start.day ?? start.import;
    try {
      let refused: string | undefined;
      for (let attempt = 0; ; attempt++) {
        const answer = await judge({
          system: start.instructions,
          prompt: [
            start.material,
            ...(request ? [`## What the user asked for this import, in their words\n${request}`] : []),
            refused ? `Your last plan was refused:\n${refused}\nAnswer with a fixed plan.` : 'Answer with your plan.',
          ].join('\n\n'),
          schema: PLAN_SCHEMA,
        });
        try {
          const plan = Plan.safeParse(answer);
          if (!plan.success) throw new PlanRefused(`the plan is refused:\n${z.prettifyError(plan.error)}`);
          const done = applyDream(memory, start.token, plan.data);
          console.log(
            `[jarvis] memory: dreamed ${what}: ${done.added.length} added, ${done.overwritten} overwritten, ${done.graded} graded`,
          );
          return;
        } catch (error) {
          if (!(error instanceof PlanRefused) || attempt > 0) throw error;
          refused = error.message;
        }
      }
    } catch (error) {
      try {
        abortDream(memory, start.token);
      } catch {}
      throw error;
    }
  }
}
