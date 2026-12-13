import { z } from 'zod';

import { PLACE_LIMIT } from './frame.ts';

export const MARK_KINDS = ['pen', 'rect', 'ellipse', 'diamond', 'arrow', 'text'] as const;
export type MarkKind = (typeof MARK_KINDS)[number];

export const MARK_ID = /^(?!f-[0-9a-f]{8}$)[A-Za-z0-9_-]{1,40}$/;
export const MAX_MARKS = 500;
export const MAX_MARK_POINTS = 2_000;
export const MAX_MARK_TEXT = 2_000;
export const MAX_MARK_SIZE = 100_000;

const at = z.number().min(-PLACE_LIMIT).max(PLACE_LIMIT);
const size = z.number().min(0).max(MAX_MARK_SIZE);
const point = z.tuple([at, at]);

export const markBodySchema = z.object({
  kind: z.enum(MARK_KINDS),
  x: at,
  y: at,
  w: size,
  h: size,
  points: z.array(point).min(2).max(MAX_MARK_POINTS).optional(),
  text: z.string().min(1).max(MAX_MARK_TEXT).optional(),
});
export type MarkBody = z.output<typeof markBodySchema>;

export const markSchema = markBodySchema.extend({ id: z.string().regex(MARK_ID) });
export type Mark = z.output<typeof markSchema>;

export function sameMark(a: MarkBody, b: MarkBody): boolean {
  return JSON.stringify(bodyOf(a)) === JSON.stringify(bodyOf(b));
}

export function bodyOf({ kind, x, y, w, h, points, text }: MarkBody): MarkBody {
  return { kind, x, y, w, h, ...(points ? { points } : {}), ...(text === undefined ? {} : { text }) };
}
