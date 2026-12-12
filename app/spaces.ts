import { FRAME_ID } from '../src/ui/frame.ts';
import { SPACE_NAME } from '../src/ui/space-name.ts';
import type { FrameMethod, LiveEvent } from '../wrapper/events.ts';

export interface SpaceRow {
  space: string;
  title: string;
}

export interface ShownFrame {
  id: string;
  title: string;
  html: string;
}

export type FrameCallEvent = Extract<LiveEvent, { type: 'frame-call' }>;

export interface ShownSpace {
  space: string;
  title: string | null;
  frames: ShownFrame[];
  calls: FrameCallEvent[];
}

export const LIST_WIDTH = 300;

const METHODS: ReadonlySet<string> = new Set<FrameMethod>(['snapshot', 'query', 'act']);

export function spaceRows(listed: unknown): SpaceRow[] {
  const spaces = (listed as { spaces?: unknown } | null)?.spaces;
  if (!Array.isArray(spaces)) return [];
  return spaces.flatMap((it): SpaceRow[] => {
    const { name, title } = (it ?? {}) as Record<string, unknown>;
    if (typeof name !== 'string' || !SPACE_NAME.test(name)) return [];
    return [{ space: name, title: typeof title === 'string' && title.trim() ? title.trim() : name }];
  });
}

export function shownSpace(read: unknown): ShownSpace | null {
  const { name, title, frames, calls } = (read ?? {}) as Record<string, unknown>;
  if (typeof name !== 'string' || !SPACE_NAME.test(name)) return null;
  return {
    space: name,
    title: typeof title === 'string' && title.trim() ? title.trim() : null,
    frames: (Array.isArray(frames) ? frames : []).flatMap((it): ShownFrame[] => {
      const frame = (it ?? {}) as Record<string, unknown>;
      if (typeof frame.id !== 'string' || !FRAME_ID.test(frame.id)) return [];
      if (typeof frame.title !== 'string' || typeof frame.html !== 'string') return [];
      return [{ id: frame.id, title: frame.title, html: frame.html }];
    }),
    calls: (Array.isArray(calls) ? calls : []).flatMap((it): FrameCallEvent[] => {
      const call = (it ?? {}) as Record<string, unknown>;
      if (typeof call.callId !== 'string' || call.space !== name) return [];
      if (typeof call.frameId !== 'string' || typeof call.method !== 'string' || !METHODS.has(call.method)) return [];
      return [
        {
          type: 'frame-call',
          callId: call.callId,
          space: name,
          frameId: call.frameId,
          method: call.method as FrameMethod,
          input: call.input,
        },
      ];
    }),
  };
}

export function matches(title: string, query: string): boolean {
  return title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
}

export function matching(rows: readonly SpaceRow[], query: string): SpaceRow[] {
  return rows.filter((row) => matches(row.title, query));
}
