export type WorkState = 'running' | 'done' | 'failed' | 'stopped';

export type WorkEnd = Exclude<WorkState, 'running'>;

export type WorkEvent =
  | { type: 'work-start'; workId: string; title: string; task: string; resumeId: string | null }
  | { type: 'work-step'; workId: string; label: string }
  | { type: 'work-resume'; workId: string }
  | { type: 'work-end'; workId: string; state: WorkEnd; report: string };

export interface Work {
  id: string;
  title: string;
  task: string;
  state: WorkState;
  resumeId: string | null;
  steps: number;
  lastStep: string | null;
  startedAt: string | null;
  endedAt: string | null;
  report: string;
  reported: boolean;
}

export type WorkFolded =
  | (WorkEvent & { at?: string })
  | { type: 'turn-start' | 'turn-add'; work?: string; at?: string }
  | { type: string; at?: string };

export function foldWork(works: Map<string, Work>, event: WorkFolded): void {
  const at = event.at ?? null;
  if ((event.type === 'turn-start' || event.type === 'turn-add') && 'work' in event && event.work) {
    const reported = works.get(event.work);
    if (reported && reported.state !== 'running') works.set(event.work, { ...reported, reported: true });
    return;
  }
  if (!isWorkEvent(event)) return;
  if (event.type === 'work-start') {
    works.set(event.workId, {
      id: event.workId,
      title: event.title,
      task: event.task,
      state: 'running',
      resumeId: event.resumeId,
      steps: 0,
      lastStep: null,
      startedAt: at,
      endedAt: null,
      report: '',
      reported: false,
    });
    return;
  }
  const work = works.get(event.workId);
  if (!work) return;
  switch (event.type) {
    case 'work-step':
      works.set(work.id, { ...work, steps: work.steps + 1, lastStep: event.label });
      return;
    case 'work-resume':
      works.set(work.id, { ...work, state: 'running', endedAt: null, reported: false });
      return;
    case 'work-end':
      works.set(work.id, { ...work, state: event.state, endedAt: at, report: event.report });
      return;
  }
}

export function isWorkEvent(event: { type: string }): event is WorkEvent {
  return (
    event.type === 'work-start' ||
    event.type === 'work-step' ||
    event.type === 'work-resume' ||
    event.type === 'work-end'
  );
}
