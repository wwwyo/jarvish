import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

import { z } from 'zod';

import type { JudgeRequest } from '../harness.ts';
import type { SettingStore } from '../setup.ts';
import { type ImportSource, originOf } from './documents.ts';
import {
  abortDream,
  applyDream,
  beginDream,
  daysToDream,
  documentsToDream,
  type DreamStart,
  type DreamStatus,
  dreamStatus,
} from './dream.ts';
import { type Memory, MemoryError, PlanRefused } from './memory.ts';
import { Plan } from './plan.ts';

export type Judge = (request: JudgeRequest) => Promise<unknown>;

const FOLDERS_KEY = 'memory-imports';

export type FolderProblem = 'not-absolute' | 'missing' | 'added' | 'same-name' | 'full' | 'unknown';

export class FolderRefused extends Error {
  readonly problem: FolderProblem;

  constructor(problem: FolderProblem) {
    super(problem);
    this.problem = problem;
  }
}
export const MAX_FOLDERS = 20;
const HOUR_MS = 60 * 60 * 1000;

const { $schema: _, ...PLAN_SCHEMA } = z.toJSONSchema(Plan, { io: 'input' });

export class ImportFolders {
  readonly #store: SettingStore;

  constructor(store: SettingStore) {
    this.#store = store;
  }

  list(): string[] {
    try {
      const parsed = z.array(z.string()).safeParse(JSON.parse(this.#store.setting(FOLDERS_KEY) ?? '[]'));
      return parsed.success ? parsed.data : [];
    } catch {
      return [];
    }
  }

  sources(): ImportSource[] {
    return this.list()
      .filter((from) => existsSync(from))
      .map((from) => ({ origin: originOf(from), from }));
  }

  add(path: string): void {
    this.#write([...this.list(), this.#checked(path, this.list())]);
  }

  replace(before: string, path: string): void {
    const list = this.list();
    const at = list.indexOf(before);
    if (at < 0) throw new FolderRefused('unknown');
    const others = list.filter((_, i) => i !== at);
    const next = [...list];
    next[at] = this.#checked(path, others);
    this.#write(next);
  }

  remove(path: string): void {
    const list = this.list();
    if (!list.includes(path)) throw new FolderRefused('unknown');
    this.#write(list.filter((each) => each !== path));
  }

  #checked(path: string, others: string[]): string {
    const trimmed = path.trim();
    if (!isAbsolute(trimmed)) throw new FolderRefused('not-absolute');
    const full = resolve(trimmed);
    if (!existsSync(full)) throw new FolderRefused('missing');
    if (others.includes(full)) throw new FolderRefused('added');
    if (others.some((other) => originOf(other) === originOf(full))) throw new FolderRefused('same-name');
    if (others.length >= MAX_FOLDERS) throw new FolderRefused('full');
    return full;
  }

  #write(list: string[]): void {
    this.#store.setSetting(FOLDERS_KEY, JSON.stringify(list));
  }
}

export interface DreamerOptions {
  memory: Memory;
  folders: () => ImportSource[];
  judge: Judge | undefined;
  everyMs?: number;
}

export class Dreamer {
  readonly #options: DreamerOptions;
  #running: Promise<void> | null = null;
  #again = false;
  #timer: NodeJS.Timeout | undefined;

  constructor(options: DreamerOptions) {
    this.#options = options;
  }

  start(): void {
    if (!this.#options.judge || this.#timer) return;
    void this.dream();
    this.#timer = setInterval(() => void this.dream(), this.#options.everyMs ?? HOUR_MS);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  status(): DreamStatus {
    return dreamStatus(this.#options.memory, this.#options.folders());
  }

  dream(): Promise<void> {
    if (!this.#options.judge) return Promise.resolve();
    if (this.#running) {
      this.#again = true;
      return this.#running;
    }
    this.#running = (async () => {
      do {
        this.#again = false;
        try {
          await this.#dreamAll();
        } catch (error) {
          console.error(`[jarvis] memory: dreaming stopped: ${(error as Error).message}`);
        }
      } while (this.#again);
    })().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  async #dreamAll(): Promise<void> {
    const { memory, folders } = this.#options;
    for (const seen = new Set<string>(); ;) {
      const day = daysToDream(memory)[0];
      if (day === undefined) break;
      if (seen.has(day)) throw new MemoryError(`${day} is still waiting after it was dreamed`);
      seen.add(day);
      await this.#dreamOne(beginDream(memory));
    }
    const givenUp: string[] = [];
    for (const document of documentsToDream(memory, folders())) {
      try {
        await this.#dreamOne(beginDream(memory, [], [document]));
      } catch (error) {
        if (!(error instanceof PlanRefused)) throw error;
        givenUp.push(document.name);
      }
    }
    if (givenUp.length > 0) console.error(`[jarvis] memory: dreaming gave up on ${givenUp.join(', ')} for now`);
  }

  async #dreamOne(start: DreamStart): Promise<void> {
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
