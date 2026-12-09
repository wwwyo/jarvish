import { randomBytes, randomUUID } from 'node:crypto';

import type { Language } from '../src/language.ts';
import { foldWork, type Work, type WorkEnd, type WorkEvent, type WorkKind } from '../src/work.ts';
import { CommandSandbox } from './claude-code/sandbox.ts';
import type { Answered } from './conversations.ts';
import type { ActionRequest, JarvisEvent, StoredEvent, TurnEndReason, TurnFrom } from './events.ts';
import type { Harness, HarnessEvent, HarnessSession } from './harness.ts';
import { SCHEDULE_INSTRUCTIONS, WORK_INSTRUCTIONS } from './instructions.ts';

export type { Work } from '../src/work.ts';

const REPORT_KEPT = 4_000;
const REPORT_AGAIN_MS = 60_000;

export const WORK_ACTION_TIMEOUT_MS = 30 * 60_000;

export const SCHEDULE_ACTION_TIMEOUT_MS = 12 * 60 * 60_000;

export const RESUMED =
  'Jarvis restarted while you were working, so your last step may not have finished. Check where things stand and carry on with the task.';

export function resumedText(task: string): string {
  return `${RESUMED}\n\nThe task:\n${task}`;
}

export function againText(task: string, text: string): string {
  return `${task}\n\n${text}`;
}

export interface WorkHost {
  note(conversationId: string, event: JarvisEvent): void;
  report(conversationId: string, from: TurnFrom, text: string, wanted: () => boolean): Promise<boolean>;
  actionForWork(conversationId: string, workId: string, request: ActionRequest): Promise<Answered>;
  workToken(conversationId: string, workId: string, actionTimeoutMs?: number): string;
  forgetWorkToken(token: string): void;
}

export interface WorkOptions {
  harness: Harness;
  host: WorkHost;
  events: () => (StoredEvent & { conversationId: string })[];
  mcpUrl: string;
  model: string | null;
  language: () => Language;
  instructions?: string;
  scheduled?: (conversationId: string, work: Work) => void;
}

interface Running {
  session: HarnessSession | null;
  token: string;
  turnId: string | null;
  text: string;
  broken: boolean;
  stopping: boolean;
}

export type Sent = 'added' | 'resumed' | 'failed' | 'unknown' | 'busy' | 'no-words';

export type Stopped = 'stopped' | 'stopping' | 'not-running';

export interface Tracked {
  readonly id: string;
  step(label: string): void;
  end(state: WorkEnd, report: string): void;
}

export interface TrackedWork {
  kind: Exclude<WorkKind, 'session'>;
  title: string;
  task: string;
  total: number;
  stop: () => void;
}

export function cutShort(work: Work): string {
  const reached = work.total === null ? `${work.steps}` : `${work.steps} of ${work.total}`;
  return `Jarvis restarted while this ran, after ${reached} steps. Starting it again picks up what is left.`;
}

const QUIET: ReadonlySet<WorkKind> = new Set(['dreaming']);

export class Works {
  readonly #options: WorkOptions;
  readonly #works = new Map<string, Work>();
  readonly #owners = new Map<string, string>();
  readonly #running = new Map<string, Running>();
  readonly #tracked = new Map<string, () => void>();
  #closing = false;

  constructor(options: WorkOptions) {
    this.#options = options;
    for (const event of options.events()) this.#fold(event.conversationId, event);
  }

  async resume(): Promise<void> {
    for (const work of Array.from(this.#works.values())) {
      const conversationId = this.#owners.get(work.id) as string;
      if (work.kind !== 'session') {
        if (work.state === 'running' && !this.#tracked.has(work.id)) {
          this.#endTracked(conversationId, work.id, 'failed', cutShort(work));
        } else if (!work.reported) await this.#report(conversationId, work.id);
      } else if (work.state === 'running') {
        if (!this.#running.has(work.id)) await this.#turn(conversationId, work.id, resumedText(work.task), false);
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

  async start(conversationId: string, title: string, task: string, from: { schedule?: string } = {}): Promise<Work> {
    const workId = randomBytes(4).toString('hex');
    const schedule = from.schedule ?? null;
    const running = this.#runningFor(conversationId, workId, schedule);
    let session: HarnessSession | null = null;
    try {
      session = await this.#open(conversationId, workId, null, schedule);
    } catch (error) {
      console.error(`[jarvis] work ${workId} could not start:`, error);
    }
    running.session = session;
    this.#note(conversationId, {
      type: 'work-start',
      workId,
      title,
      task,
      resumeId: session?.resumeId ?? null,
      ...(schedule === null ? {} : { schedule }),
    });
    if (!session) this.#end(conversationId, workId, 'failed');
    else await this.#send(conversationId, workId, running, task);
    return this.#works.get(workId) as Work;
  }

  track(conversationId: string, spec: TrackedWork): Tracked {
    const workId = randomBytes(4).toString('hex');
    this.#owners.set(workId, conversationId);
    this.#tracked.set(workId, spec.stop);
    const { kind, title, task, total } = spec;
    this.#note(conversationId, { type: 'work-start', workId, title, task, resumeId: null, kind, total });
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

  async send(conversationId: string, workId: string, text: string): Promise<Sent> {
    const work = this.get(conversationId, workId);
    if (!work) return 'unknown';
    if (work.kind !== 'session') return 'no-words';
    const running = this.#running.get(workId);
    if (running) {
      if (running.turnId === null || !running.session?.add) return 'busy';
      return (await running.session.add(running.turnId, text).catch(() => false)) ? 'added' : 'busy';
    }
    const prompt = work.resumeId === null ? againText(work.task, text) : text;
    return (await this.#turn(conversationId, workId, prompt, true)) ? 'resumed' : 'failed';
  }

  async stop(conversationId: string, workId: string): Promise<Stopped> {
    if (!this.get(conversationId, workId)) return 'not-running';
    const stopTracked = this.#tracked.get(workId);
    if (stopTracked) {
      stopTracked();
      return this.#tracked.has(workId) ? 'stopping' : 'stopped';
    }
    const running = this.#running.get(workId);
    if (!running) return 'not-running';
    running.stopping = true;
    await running.session?.abort().catch(() => undefined);
    if (this.#running.get(workId) === running) this.#end(conversationId, workId, 'stopped');
    return 'stopped';
  }

  async close(): Promise<void> {
    this.#closing = true;
    const running = [...this.#running.values()];
    this.#running.clear();
    this.#tracked.clear();
    for (const it of running) this.#options.host.forgetWorkToken(it.token);
    await Promise.allSettled(running.map((it) => it.session?.close()));
  }

  async #turn(conversationId: string, workId: string, text: string, again: boolean): Promise<boolean> {
    const resumeId = this.#works.get(workId)?.resumeId ?? null;
    const schedule = this.#works.get(workId)?.schedule ?? null;
    const running = this.#runningFor(conversationId, workId, schedule);
    try {
      running.session = await this.#open(conversationId, workId, resumeId, schedule);
    } catch (error) {
      console.error(`[jarvis] work ${workId} could not start again:`, error);
      if (!again) this.#end(conversationId, workId, 'failed');
      else if (this.#running.get(workId) === running) {
        this.#running.delete(workId);
        this.#options.host.forgetWorkToken(running.token);
      }
      return false;
    }
    if (again || running.session.resumeId !== resumeId) {
      this.#note(conversationId, { type: 'work-resume', workId, resumeId: running.session.resumeId });
    }
    await this.#send(conversationId, workId, running, text);
    return true;
  }

  async #send(conversationId: string, workId: string, running: Running, text: string): Promise<void> {
    const turnId = randomUUID();
    running.turnId = turnId;
    running.text = '';
    running.broken = false;
    try {
      await running.session?.send(turnId, text);
    } catch (error) {
      console.error(`[jarvis] work ${workId} failed:`, error);
      if (this.#running.get(workId) === running && running.turnId === turnId) {
        this.#end(conversationId, workId, 'failed');
      }
    }
  }

  #runningFor(conversationId: string, workId: string, schedule: string | null): Running {
    this.#owners.set(workId, conversationId);
    const running: Running = {
      session: null,
      token: this.#options.host.workToken(conversationId, workId, actionTimeout(schedule)),
      turnId: null,
      text: '',
      broken: false,
      stopping: false,
    };
    this.#running.set(workId, running);
    return running;
  }

  #open(
    conversationId: string,
    workId: string,
    resumeId: string | null,
    schedule: string | null,
  ): Promise<HarnessSession> {
    const running = this.#running.get(workId) as Running;
    const { harness, host, mcpUrl, model, language } = this.#options;
    return harness.start({
      conversationId: `work-${workId}`,
      resumeId,
      model,
      instructions: schedule === null ? (this.#options.instructions ?? WORK_INSTRUCTIONS) : SCHEDULE_INSTRUCTIONS,
      actionTimeoutMs: actionTimeout(schedule),
      commands: new CommandSandbox(),
      ...(schedule === null ? {} : { permissionMode: 'default' as const }),
      language,
      mcp: { url: mcpUrl, token: running.token },
      emit: (event) => this.#heard(conversationId, workId, running, event),
      action: async (request) => (await host.actionForWork(conversationId, workId, request)).choice,
      actionForm: (request) => host.actionForWork(conversationId, workId, request),
    });
  }

  #heard(conversationId: string, workId: string, running: Running, event: HarnessEvent): void {
    if (this.#closing || this.#running.get(workId) !== running) return;
    if (!('turnId' in event) || event.turnId !== running.turnId) return;
    switch (event.type) {
      case 'text-delta':
        if (running.broken && /\S/.test(event.text)) {
          running.text = '';
          running.broken = false;
        }
        running.text += event.text;
        return;
      case 'text-end':
        running.broken = true;
        return;
      case 'tool':
        if (event.phase === 'start') {
          this.#note(conversationId, { type: 'work-step', workId, label: event.label || event.name });
        }
        return;
      case 'turn-end':
        this.#end(conversationId, workId, ended(event.reason, running.stopping));
        return;
      default:
        return;
    }
  }

  #end(conversationId: string, workId: string, state: WorkEnd): void {
    const running = this.#running.get(workId);
    this.#running.delete(workId);
    if (running) {
      this.#options.host.forgetWorkToken(running.token);
      void running.session?.close().catch(() => undefined);
    }
    const report = (running?.text ?? '').trim().slice(-REPORT_KEPT);
    this.#note(conversationId, { type: 'work-end', workId, state, report });
    if (running?.stopping) {
      const work = this.#works.get(workId);
      if (work && work.schedule !== null) this.#tellScheduled(conversationId, work);
      return;
    }
    void this.#report(conversationId, workId);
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
    if (work.schedule !== null && this.#options.scheduled) {
      if (this.#tellScheduled(conversationId, work)) {
        this.#note(conversationId, { type: 'work-told', workId, ends: work.ends });
      }
      return;
    }
    const wanted = () => {
      const now = this.#works.get(workId);
      return !this.#closing && now?.state !== 'running' && now?.ends === work.ends && !now.reported;
    };
    try {
      if (await this.#options.host.report(conversationId, { work: workId }, reportText(work), wanted)) {
        this.#note(conversationId, { type: 'work-told', workId, ends: work.ends });
      }
    } catch (error) {
      console.error(`[jarvis] could not report work ${workId}:`, error);
      if (wanted()) setTimeout(() => void this.#report(conversationId, workId), REPORT_AGAIN_MS).unref();
    }
  }

  #tellScheduled(conversationId: string, work: Work): boolean {
    try {
      this.#options.scheduled?.(conversationId, work);
      return true;
    } catch (error) {
      console.error(`[jarvis] could not keep the result of the scheduled work ${work.id}:`, error);
      return false;
    }
  }

  #note(conversationId: string, event: WorkEvent): void {
    this.#fold(conversationId, event);
    this.#options.host.note(conversationId, event);
  }

  #fold(conversationId: string, event: JarvisEvent & { at?: string }): void {
    if (event.type === 'work-start') this.#owners.set(event.workId, conversationId);
    foldWork(this.#works, { ...event, at: event.at ?? new Date().toISOString() });
  }
}

function actionTimeout(schedule: string | null): number {
  return schedule === null ? WORK_ACTION_TIMEOUT_MS : SCHEDULE_ACTION_TIMEOUT_MS;
}

function ended(reason: TurnEndReason, stopping: boolean): WorkEnd {
  if (reason === 'completed') return 'done';
  if (reason === 'aborted' && stopping) return 'stopped';
  return 'failed';
}

export function reportText(work: Work): string {
  const how = { done: 'is done', failed: 'failed', stopped: 'was stopped', running: 'is running' }[work.state];
  const report = work.report || '(It left no report.)';
  return `[Jarvis] The work ${JSON.stringify(work.title)} (${work.id}) ${how}. Its report:\n\n${report}\n\nTell the user in a sentence or two what came of it.`;
}
