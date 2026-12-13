import { z } from 'zod';

import { MAX_IMAGE_BASE64 } from './images.ts';

export const MAX_SEEN_NAME = 200;
export const MAX_SELECTION = 8_000;
export const MAX_UNDER_TEXT = 4_000;
export const MAX_ROLE = 64;
export const SEEN_IMAGE_TYPES = ['image/png', 'image/jpeg'] as const;

const capped = (max: number) => z.string().transform((text) => (text.length > max ? text.slice(0, max) : text));

const pointSchema = z.object({ x: z.number().finite(), y: z.number().finite() });

export const seenSchema = z.object({
  pid: z.number().int().positive(),
  app: capped(MAX_SEEN_NAME),
  window: capped(MAX_SEEN_NAME).nullable(),
  pointer: pointSchema.nullable(),
});
export type Seen = z.output<typeof seenSchema>;

const boundsSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().nonnegative(),
  height: z.number().finite().nonnegative(),
});

const underSchema = z.object({
  role: capped(MAX_ROLE),
  label: capped(MAX_SEEN_NAME).nullable(),
  text: capped(MAX_UNDER_TEXT),
  bounds: boundsSchema,
});

export const seenReadSchema = z.object({
  selection: capped(MAX_SELECTION).nullable(),
  under: underSchema.nullable(),
  window: capped(MAX_SEEN_NAME).nullable(),
});
export type SeenRead = z.output<typeof seenReadSchema>;

export const seenImageSchema = z.object({
  type: z.enum(SEEN_IMAGE_TYPES),
  data: z
    .string()
    .min(1)
    .max(MAX_IMAGE_BASE64)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
export type SeenImage = z.output<typeof seenImageSchema>;

export const lookedSchema = z.union([z.object({ read: seenReadSchema }), z.object({ image: seenImageSchema })]);
export type Looked = z.output<typeof lookedSchema>;
