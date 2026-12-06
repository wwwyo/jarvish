import { z } from 'zod';

import { WINDOW_NAME } from './window-name.ts';

const choices = z.object({
  type: z.literal('choices'),
  options: z.array(z.string().min(1).max(80)).min(1).max(6),
});

const meter = z.object({
  type: z.literal('meter'),
  label: z.string().min(1).max(80),
  value: z.number(),
  min: z.number().default(0),
  max: z.number().default(100),
});

const list = z.object({
  type: z.literal('list'),
  items: z.array(z.string().min(1).max(200)).min(1).max(20),
});

const work = z.object({
  type: z.literal('work'),
  id: z
    .string()
    .regex(/^[0-9a-f]{8}$/)
    .optional()
    .describe("One work's id; all of them when left out"),
});

export const uiBlockSchema = z.discriminatedUnion('type', [choices, meter, list, work]);
export type UiBlock = z.output<typeof uiBlockSchema>;

export { WINDOW_NAME } from './window-name.ts';

export const windowNameSchema = z.string().regex(WINDOW_NAME).describe('The subject, e.g. "tokyo-weather"');

export const showUiInputSchema = z.object({
  blocks: z.array(uiBlockSchema).min(1).max(8),
  window: windowNameSchema.optional(),
});
export type ShowUiInput = z.output<typeof showUiInputSchema>;

export const SHOW_UI_TOOL = 'show_ui';

export const showVisualInputSchema = z.object({
  title: z.string().min(1).max(80),
  html: z.string().min(1).max(200_000),
  window: windowNameSchema.optional(),
});
export type ShowVisualInput = z.output<typeof showVisualInputSchema>;

export const SHOW_VISUAL_TOOL = 'show_visual';
