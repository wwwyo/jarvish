import { z } from 'zod';

import { FRAME_ID, spaceNameSchema } from './ui/frame.ts';

export const MAX_POINTED_PARTS = 5;
export const MAX_PART_TEXT = 200;
export const MAX_PART_NAME = 64;

export const pointedPartSchema = z.object({
  ref: z.string().min(1).max(MAX_PART_NAME).optional(),
  component: z.string().min(1).max(MAX_PART_NAME).optional(),
  text: z.string().max(MAX_PART_TEXT),
});
export type PointedPart = z.output<typeof pointedPartSchema>;

export const pointedSchema = z.object({
  space: spaceNameSchema,
  frame: z.string().regex(FRAME_ID),
  parts: z.array(pointedPartSchema).max(MAX_POINTED_PARTS),
});
export type Pointed = z.output<typeof pointedSchema>;

export function pointedParts(found: unknown): PointedPart[] {
  if (!Array.isArray(found)) return [];
  return found
    .flatMap((each: unknown) => {
      if (!each || typeof each !== 'object') return [];
      const { ref, component, text } = each as Record<string, unknown>;
      const part = pointedPartSchema.safeParse({
        ...(typeof ref === 'string' && ref !== '' ? { ref: ref.slice(0, MAX_PART_NAME) } : {}),
        ...(typeof component === 'string' && component !== '' ? { component: component.slice(0, MAX_PART_NAME) } : {}),
        text: typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, MAX_PART_TEXT) : '',
      });
      return part.success && (part.data.ref !== undefined || part.data.text !== '') ? [part.data] : [];
    })
    .slice(0, MAX_POINTED_PARTS);
}
