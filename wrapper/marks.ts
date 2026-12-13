import { type PointedPart, pointedParts } from '../src/pointed.ts';
import type { FrameBox } from '../src/ui/frame.ts';
import type { Mark } from '../src/ui/mark.ts';
import type { KeptMark } from './spaces.ts';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Spot {
  frame: string;
  box: Box;
}

export interface MarkSpots {
  on: Spot[];
  from?: Spot;
  to?: Spot;
}

type Placed = { readonly id: string; readonly box: FrameBox };
export type PartsOf = (frame: string, boxes: Box[]) => Promise<PointedPart[][] | string>;

export const MAX_SHOWN_MARKS = 40;

export function spotsOf(mark: Mark, frames: readonly Placed[]): MarkSpots {
  const arrow = endsOf(mark);
  if (arrow) {
    const from = spotAt(arrow.start, frames);
    const to = spotAt(arrow.end, frames);
    return { on: [], ...(from ? { from } : {}), ...(to ? { to } : {}) };
  }
  return {
    on: frames.flatMap(({ id, box }) => {
      const left = Math.max(mark.x, box.x);
      const top = Math.max(mark.y, box.y);
      const right = Math.min(mark.x + mark.w, box.x + box.w);
      const bottom = Math.min(mark.y + mark.h, box.y + box.h);
      if (right < left || bottom < top) return [];
      return [{ frame: id, box: within(box, left, top, right - left, bottom - top) }];
    }),
  };
}

function endsOf(mark: Mark): { start: [number, number]; end: [number, number] } | null {
  const start = mark.points?.[0];
  const end = mark.points?.at(-1);
  return mark.kind === 'arrow' && start && end ? { start, end } : null;
}

function spotAt([x, y]: readonly [number, number], frames: readonly Placed[]): Spot | undefined {
  const hit = frames.findLast(({ box }) => x >= box.x && y >= box.y && x <= box.x + box.w && y <= box.y + box.h);
  return hit ? { frame: hit.id, box: within(hit.box, x, y, 0, 0) } : undefined;
}

function within(frame: FrameBox, x: number, y: number, w: number, h: number): Box {
  return {
    x: share((x - frame.x) / frame.w),
    y: share((y - frame.y) / frame.h),
    w: share(w / frame.w),
    h: share(h / frame.h),
  };
}

function share(value: number): number {
  return Math.round(Math.min(1, Math.max(0, value)) * 1_000) / 1_000;
}

type Target = { frame: string; box: Box; parts: PointedPart[] | string };

export interface ShownMark {
  kind: Mark['kind'];
  new: boolean;
  box: Box;
  text?: string;
  start?: [number, number];
  end?: [number, number];
  on: Target[];
  from?: Target;
  to?: Target;
}

export async function shownMarks(
  marks: readonly KeptMark[],
  frames: readonly Placed[],
  partsOf: PartsOf,
): Promise<{ marks: ShownMark[]; read: string[]; more: number }> {
  const newest = [...marks].reverse();
  const picked = [...newest.filter((it) => it.unread), ...newest.filter((it) => !it.unread)].slice(0, MAX_SHOWN_MARKS);
  const spotted = picked.map((mark) => ({ mark, spots: spotsOf(mark, frames) }));
  const asked = new Map<string, Box[]>();
  const indexOf = (spot: Spot) => {
    const boxes = asked.get(spot.frame) ?? [];
    asked.set(spot.frame, boxes);
    return boxes.push(spot.box) - 1;
  };
  const indexed = spotted.map(({ mark, spots }) => ({
    mark,
    on: spots.on.map((spot) => ({ spot, index: indexOf(spot) })),
    from: spots.from ? { spot: spots.from, index: indexOf(spots.from) } : undefined,
    to: spots.to ? { spot: spots.to, index: indexOf(spots.to) } : undefined,
  }));
  const answers = new Map(
    await Promise.all([...asked].map(async ([frame, boxes]) => [frame, await partsOf(frame, boxes)] as const)),
  );
  const target = ({ spot, index }: { spot: Spot; index: number }): Target => {
    const answer = answers.get(spot.frame);
    return { ...spot, parts: typeof answer === 'string' ? answer : (answer?.[index] ?? []) };
  };
  return {
    marks: indexed.map(({ mark, on, from, to }) => ({
      kind: mark.kind,
      new: mark.unread,
      box: { x: Math.round(mark.x), y: Math.round(mark.y), w: Math.round(mark.w), h: Math.round(mark.h) },
      ...(mark.text === undefined ? {} : { text: mark.text }),
      ...ends(mark),
      on: on.map(target),
      ...(from ? { from: target(from) } : {}),
      ...(to ? { to: target(to) } : {}),
    })),
    read: picked.filter((mark) => mark.unread).map((mark) => mark.id),
    more: marks.length - picked.length,
  };
}

function ends(mark: Mark): { start?: [number, number]; end?: [number, number] } {
  const arrow = endsOf(mark);
  return arrow ? { start: rounded(arrow.start), end: rounded(arrow.end) } : {};
}

function rounded([x, y]: readonly [number, number]): [number, number] {
  return [Math.round(x), Math.round(y)];
}

export function partsLists(answer: unknown, count: number): PointedPart[][] {
  const lists = Array.isArray(answer) ? answer : [];
  return Array.from({ length: count }, (_, index) => pointedParts(lists[index]));
}
