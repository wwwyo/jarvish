import { besideBox, FRAME_ID, type FrameBox, frameBoxSchema } from '../src/ui/frame.ts';
import { type Mark, markSchema } from '../src/ui/mark.ts';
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
  box: FrameBox;
}

export type FrameCallEvent = Extract<LiveEvent, { type: 'frame-call' }>;

export interface ShownSpace {
  space: string;
  title: string | null;
  frames: ShownFrame[];
  marks: Mark[];
  calls: FrameCallEvent[];
}

export const LIST_WIDTH = 300;

const METHODS: ReadonlySet<string> = new Set<FrameMethod>(['snapshot', 'query', 'act', 'within']);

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
  const { name, title, frames, marks, calls } = (read ?? {}) as Record<string, unknown>;
  if (typeof name !== 'string' || !SPACE_NAME.test(name)) return null;
  return {
    space: name,
    title: typeof title === 'string' && title.trim() ? title.trim() : null,
    frames: shownFrames(Array.isArray(frames) ? frames : []),
    marks: (Array.isArray(marks) ? marks : []).flatMap((it): Mark[] => {
      const mark = markSchema.safeParse(it);
      return mark.success ? [mark.data] : [];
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

function shownFrames(listed: readonly unknown[]): ShownFrame[] {
  const shown: ShownFrame[] = [];
  for (const it of listed) {
    const frame = (it ?? {}) as Record<string, unknown>;
    if (typeof frame.id !== 'string' || !FRAME_ID.test(frame.id)) continue;
    if (typeof frame.title !== 'string' || typeof frame.html !== 'string') continue;
    const box = frameBoxSchema.safeParse(frame.box);
    shown.push({
      id: frame.id,
      title: frame.title,
      html: frame.html,
      box: box.success ? box.data : besideBox(shown.at(-1)?.box ?? null),
    });
  }
  return shown;
}

export function matches(title: string, query: string): boolean {
  return title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
}

export function matching(rows: readonly SpaceRow[], query: string): SpaceRow[] {
  return rows.filter((row) => matches(row.title, query));
}
