import { randomBytes } from 'node:crypto';

import type { TurnFrom } from '@navie/shared/turn-from.ts';
import { foldWork, type Work, type WorkEnd, type WorkEvent, type WorkKind } from '@navie/shared/work.ts';

import type { NavieEvent, StoredEvent } from './events.ts';

export type { Work } from '@navie/shared/work.ts';

const REPORT_KEPT = 4_000;
const REPORT_AGAIN_MS = 60_000;

export interface WorkHost {
  note(conversationId: string, event: NavieEvent): void;
  report(conversationId: string, from: TurnFrom, text: string, wanted: () => boolean): Promise<boolean>;
}

export interface WorkOptions {
  host: WorkHost;
  events: () => (StoredEvent & { conversationId: string })[];
}

export type Stopped = 'stopped' | 'stopping' | 'not-running';

export interface Tracked {
  readonly id: string;
  step(label: string): void;
  end(state: WorkEnd, report: string): void;
}

export interface TrackedWork {
  kind: WorkKind;
  title: string;
  task: string;
  total: number;
  stop: () => void;
}

export function cutShort(work: Work): string {
  const reached = work.total === null ? `${work.steps}` : `${work.steps} of ${work.total}`;
  return `Navie restarted while this ran, after ${reached} steps. Starting it again picks up what is left.`;
}

const QUIET: ReadonlySet<WorkKind> = new Set(['dreaming']);

export class Works {
  readonly #options: WorkOptions;
  readonly #works = new Map<string, Work>();
  readonly #owners = new Map<string, string>();
  readonly #tracked = new Map<string, () => void>();
  #closing = false;

  constructor(options: WorkOptions) {
    this.#options = options;
    for (const event of options.events()) this.#fold(event.conversationId, event);
  }

  async resume(): Promise<void> {
    for (const work of Array.from(this.#works.values())) {
      const conversationId = this.#owners.get(work.id) as string;
      if (work.state === 'running' && !this.#tracked.has(work.id)) {
        this.#endTracked(conversationId, work.id, 'failed', cutShort(work));
      } else if (!work.reported) await this.#report(conversationId, work.id);
    }
  }

  all(): Work[] {
    return [...this.#works.values()];
  }

  list(conversationId: string): Work[] {
    return [...this.#works.values()].filter((work) => this.#owners.get(work.id) === conversationId);
  }

  get(conversationId: string, workId: string): Work | null {
    return this.#owners.get(workId) === conversationId ? (this.#works.get(workId) ?? null) : null;
  }

  track(conversationId: string, spec: TrackedWork): Tracked {
    const workId = randomBytes(4).toString('hex');
    this.#owners.set(workId, conversationId);
    this.#tracked.set(workId, spec.stop);
    const { kind, title, task, total } = spec;
    this.#note(conversationId, { type: 'work-start', workId, title, task, kind, total });
    return {
      id: workId,
      step: (label) => {
        if (this.#tracked.has(workId)) this.#note(conversationId, { type: 'work-step', workId, label });
      },
      end: (state, report) => {
        if (this.#tracked.delete(workId)) this.#endTracked(conversationId, workId, state, report);
      },
    };
  }

  stop(conversationId: string, workId: string): Stopped {
    if (!this.get(conversationId, workId)) return 'not-running';
    const stopTracked = this.#tracked.get(workId);
    if (!stopTracked) return 'not-running';
    stopTracked();
    return this.#tracked.has(workId) ? 'stopping' : 'stopped';
  }

  close(): void {
    this.#closing = true;
    this.#tracked.clear();
  }

  #endTracked(conversationId: string, workId: string, state: WorkEnd, report: string): void {
    this.#note(conversationId, { type: 'work-end', workId, state, report: report.trim().slice(-REPORT_KEPT) });
    const work = this.#works.get(workId) as Work;
    if (QUIET.has(work.kind) && !work.reported) {
      this.#note(conversationId, { type: 'work-told', workId, ends: work.ends });
    }
    if (state !== 'stopped' && !this.#closing) void this.#report(conversationId, workId);
  }

  async #report(conversationId: string, workId: string): Promise<void> {
    const work = this.#works.get(workId);
    if (!work || work.state === 'running' || work.reported) return;
    const wanted = () => {
      const now = this.#works.get(workId);
      return !this.#closing && now?.state !== 'running' && now?.ends === work.ends && !now.reported;
    };
    try {
      if (await this.#options.host.report(conversationId, { work: workId }, reportText(work), wanted)) {
        this.#note(conversationId, { type: 'work-told', workId, ends: work.ends });
      }
    } catch (error) {
      console.error(`[navie] could not report work ${workId}:`, error);
      if (wanted()) setTimeout(() => void this.#report(conversationId, workId), REPORT_AGAIN_MS).unref();
    }
  }

  #note(conversationId: string, event: WorkEvent): void {
    this.#fold(conversationId, event);
    this.#options.host.note(conversationId, event);
  }

  #fold(conversationId: string, event: NavieEvent & { at?: string }): void {
    if (event.type === 'work-start') this.#owners.set(event.workId, conversationId);
    foldWork(this.#works, { ...event, at: event.at ?? new Date().toISOString() });
  }
}

export function reportText(work: Work): string {
  const how = { done: 'is done', failed: 'failed', stopped: 'was stopped', running: 'is running' }[work.state];
  const report = work.report || '(It left no report.)';
  return `[Navie] The work ${JSON.stringify(work.title)} (${work.id}) ${how}. Its report:\n\n${report}\n\nTell the user in a sentence or two what came of it.`;
}
