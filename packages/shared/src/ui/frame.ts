import { z } from 'zod';

export const FRAME_ID = /^f-[0-9a-f]{8}$/;

export const frameAddInputSchema = z.object({
  title: z.string().min(1).max(80),
  html: z.string().min(1).max(200_000),
});
export type FrameAddInput = z.output<typeof frameAddInputSchema>;

export const FRAME_ADD_TOOL = 'frame_add';
