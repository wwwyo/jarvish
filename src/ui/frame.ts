import { z } from 'zod';

import { SPACE_NAME } from './space-name.ts';

export { SPACE_NAME } from './space-name.ts';

export const spaceNameSchema = z.string().regex(SPACE_NAME).describe('The subject, e.g. "tokyo-weather"');

export const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const MAX_HOSTS = 8;
export const FRAME_ID = /^f-[0-9a-f]{8}$/;
export const FETCH_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

export const hostsSchema = z
  .array(z.string().regex(HOST))
  .max(MAX_HOSTS)
  .describe('Hosts its fetch may reach, e.g. "api.cloudflare.com"');

export const frameAddInputSchema = z.object({
  title: z.string().min(1).max(80),
  html: z.string().min(1).max(200_000),
  space: spaceNameSchema,
  hosts: hostsSchema.optional(),
});
export type FrameAddInput = z.output<typeof frameAddInputSchema>;

export const FRAME_ADD_TOOL = 'frame_add';

export const FRAME_SIZE = { minWidth: 160, maxWidth: 2_000, width: 640, minHeight: 48, maxHeight: 20_000, height: 240 };
export const FRAME_GAP = 48;
export const PLACE_LIMIT = 1_000_000;

export const frameBoxSchema = z.object({
  x: z.number().min(-PLACE_LIMIT).max(PLACE_LIMIT),
  y: z.number().min(-PLACE_LIMIT).max(PLACE_LIMIT),
  w: z.number().min(FRAME_SIZE.minWidth).max(FRAME_SIZE.maxWidth),
  h: z.number().min(FRAME_SIZE.minHeight).max(FRAME_SIZE.maxHeight),
});
export type FrameBox = z.output<typeof frameBoxSchema>;

export function besideBox(latest: FrameBox | null): FrameBox {
  if (latest === null) return { x: 0, y: 0, w: FRAME_SIZE.width, h: FRAME_SIZE.height };
  return {
    x: Math.min(PLACE_LIMIT, latest.x + latest.w + FRAME_GAP),
    y: latest.y,
    w: FRAME_SIZE.width,
    h: FRAME_SIZE.height,
  };
}
