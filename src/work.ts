export type WorkState = 'running' | 'done' | 'failed' | 'stopped';

export type WorkEnd = Exclude<WorkState, 'running'>;

export type WorkKind = 'session' | 'import' | 'dreaming';

export const RECENT_STEPS = 5;

export type WorkEvent =
  | {
      type: 'work-start';
      workId: string;
      title: string;
      task: string;
      resumeId: string | null;
      kind?: WorkKind;
      total?: number;
      schedule?: string;
    }
  | { type: 'work-step'; workId: string; label: string }
  | { type: 'work-resume'; workId: string; resumeId: string | null }
  | { type: 'work-end'; workId: string; state: WorkEnd; report: string }
  | { type: 'work-told'; workId: string; ends: number };

export interface Work {
  id: string;
  title: string;
  task: string;
  kind: WorkKind;
  state: WorkState;
  resumeId: string | null;
  steps: number;
  total: number | null;
  lastStep: string | null;
  recentSteps: string[];
  startedAt: string | null;
  endedAt: string | null;
  report: string;
  ends: number;
  reported: boolean;
  schedule: string | null;
}

export type WorkFolded = (WorkEvent & { at?: string }) | { type: string; at?: string };

export function foldWork(works: Map<string, Work>, event: WorkFolded): void {
  const at = event.at ?? null;
  if (!isWorkEvent(event)) return;
  if (event.type === 'work-start') {
    works.set(event.workId, {
      id: event.workId,
      title: event.title,
      task: event.task,
      kind: event.kind ?? 'session',
      state: 'running',
      resumeId: event.resumeId,
      steps: 0,
      total: event.total ?? null,
      lastStep: null,
      recentSteps: [],
      startedAt: at,
      endedAt: null,
      report: '',
      ends: 0,
      reported: false,
      schedule: event.schedule ?? null,
    });
    return;
  }
  const work = works.get(event.workId);
  if (!work) return;
  switch (event.type) {
    case 'work-step':
      works.set(work.id, {
        ...work,
        steps: work.steps + 1,
        lastStep: event.label,
        recentSteps: [...work.recentSteps, event.label].slice(-RECENT_STEPS),
      });
      return;
    case 'work-resume':
      works.set(work.id, {
        ...work,
        state: 'running',
        resumeId: event.resumeId ?? work.resumeId,
        endedAt: null,
        reported: false,
      });
      return;
    case 'work-end':
      works.set(work.id, {
        ...work,
        state: event.state,
        endedAt: at,
        report: event.report,
        ends: work.ends + 1,
        reported: event.state === 'stopped',
      });
      return;
    case 'work-told':
      if (work.state !== 'running' && work.ends === event.ends) works.set(work.id, { ...work, reported: true });
      return;
  }
}

export function isWorkEvent(event: { type: string }): event is WorkEvent {
  return (
    event.type === 'work-start' ||
    event.type === 'work-step' ||
    event.type === 'work-resume' ||
    event.type === 'work-end' ||
    event.type === 'work-told'
  );
}
