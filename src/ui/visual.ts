import { z } from 'zod';

import { SPACE_NAME } from './space-name.ts';

export { SPACE_NAME } from './space-name.ts';

export const spaceNameSchema = z.string().regex(SPACE_NAME).describe('The subject, e.g. "tokyo-weather"');

export const showVisualInputSchema = z.object({
  title: z.string().min(1).max(80),
  html: z.string().min(1).max(200_000),
  space: spaceNameSchema.optional(),
});
export type ShowVisualInput = z.output<typeof showVisualInputSchema>;

export const SHOW_VISUAL_TOOL = 'show_visual';
