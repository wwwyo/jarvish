import type { Work } from '../src/work.ts';

export const FRAME = { say: 'jarvisSay', works: 'jarvisWorks' } as const;

export const MAX_SAY = 200;

export type FrameWork = Pick<Work, 'id' | 'title' | 'kind' | 'state' | 'steps' | 'total' | 'lastStep'>;

export function frameWorks(works: ReadonlyMap<string, Work>): FrameWork[] {
  return [...works.values()]
    .reverse()
    .map(({ id, title, kind, state, steps, total, lastStep }) => ({ id, title, kind, state, steps, total, lastStep }));
}

export function saidInFrame(data: unknown, activated: boolean): string | null {
  if (!activated || !data || typeof data !== 'object') return null;
  const text = (data as Record<string, unknown>)[FRAME.say];
  if (typeof text !== 'string') return null;
  const said = text.trim();
  return said.length > 0 && said.length <= MAX_SAY ? said : null;
}
