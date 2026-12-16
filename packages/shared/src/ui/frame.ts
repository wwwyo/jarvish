import { z } from 'zod';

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
  hosts: hostsSchema.optional(),
});
export type FrameAddInput = z.output<typeof frameAddInputSchema>;

export const FRAME_ADD_TOOL = 'frame_add';
