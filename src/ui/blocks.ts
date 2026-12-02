// The UI pieces Jarvis adds to a reply, shared by the wrapper (checking show_ui's input) and the app (drawing them in app/Blocks.tsx).
// To add a piece, add its type here and how to draw it in app/Blocks.tsx.
import * as v from 'valibot';

const choices = v.object({
  type: v.literal('choices'),
  /** Pressing it sends label to Jarvis as the user's reply, as it is. */
  options: v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(80))), v.minLength(1), v.maxLength(6)),
});

const meter = v.object({
  type: v.literal('meter'),
  label: v.pipe(v.string(), v.minLength(1), v.maxLength(80)),
  value: v.number(),
  min: v.optional(v.number(), 0),
  max: v.optional(v.number(), 100),
});

const list = v.object({
  type: v.literal('list'),
  items: v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(200))), v.minLength(1), v.maxLength(20)),
});

export const uiBlockSchema = v.variant('type', [choices, meter, list]);
export type UiBlock = v.InferOutput<typeof uiBlockSchema>;

export const showUiInputSchema = v.object({
  blocks: v.pipe(v.array(uiBlockSchema), v.minLength(1), v.maxLength(8)),
});
export type ShowUiInput = v.InferOutput<typeof showUiInputSchema>;

/** The names the screen tells the tool calls apart by. */
export const SHOW_UI_TOOL = 'show_ui';

/**
 * A free-form visual Jarvis writes when asked to show something: an HTML document (with scripts, SVG, canvas,
 * animation). The app draws it in a sandboxed frame with no fetch or connections and no access to the app or the Mac,
 * where React, htm and UI SDK's components are preloaded and optional to use.
 */
export const showVisualInputSchema = v.object({
  title: v.pipe(v.string(), v.minLength(1), v.maxLength(80)),
  html: v.pipe(v.string(), v.minLength(1), v.maxLength(200_000)),
});
export type ShowVisualInput = v.InferOutput<typeof showVisualInputSchema>;

export const SHOW_VISUAL_TOOL = 'show_visual';
