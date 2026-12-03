// The UI pieces Jarvis adds to a reply, shared by the wrapper (checking show_ui's input) and the app (drawing them in app/Blocks.tsx).
// To add a piece, add its type here and how to draw it in app/Blocks.tsx.
import { z } from 'zod';

import { WINDOW_NAME } from './window-name.ts';

const choices = z.object({
  type: z.literal('choices'),
  /** Pressing it sends label to Jarvis as the user's reply, as it is. */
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

export const uiBlockSchema = z.discriminatedUnion('type', [choices, meter, list]);
export type UiBlock = z.output<typeof uiBlockSchema>;

export { WINDOW_NAME } from './window-name.ts';

export const windowNameSchema = z
  .string()
  .regex(WINDOW_NAME)
  .describe(
    'The subject this belongs to, as a short lowercase name (e.g. "tokyo-weather", "march-budget"). Things shown under the same name share one window, which comes to the front; a new name opens a new window beside the others. Left out, it joins the window of what this reply already showed, or opens a new one.',
  );

export const showUiInputSchema = z.object({
  blocks: z.array(uiBlockSchema).min(1).max(8),
  window: windowNameSchema.optional(),
});
export type ShowUiInput = z.output<typeof showUiInputSchema>;

/** The names the screen tells the tool calls apart by. */
export const SHOW_UI_TOOL = 'show_ui';

/**
 * A free-form visual Jarvis writes when asked to show something: an HTML document (with scripts, SVG, canvas,
 * animation). The app draws it in a sandboxed frame with no fetch or connections and no access to the app or the Mac,
 * where React, htm and UI SDK's components are preloaded and optional to use.
 */
export const showVisualInputSchema = z.object({
  title: z.string().min(1).max(80),
  html: z.string().min(1).max(200_000),
  window: windowNameSchema.optional(),
});
export type ShowVisualInput = z.output<typeof showVisualInputSchema>;

export const SHOW_VISUAL_TOOL = 'show_visual';
