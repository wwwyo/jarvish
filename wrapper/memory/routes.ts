import { Hono } from 'hono';
import { z } from 'zod';

import { DREAM_HOURS, type Dreamer, type DreamerStatus } from './dreamer.ts';
import type { Memory } from './memory.ts';

export interface MemorySetup {
  memory: Memory;
  dreamer: Dreamer;
}

export type MemoryView = { dir: string; judges: boolean } & DreamerStatus;

const scheduleBody = z.strictObject({
  hour: z
    .number()
    .int()
    .refine((hour) => DREAM_HOURS.includes(hour))
    .nullable(),
});

export function memoryView({ memory, dreamer }: MemorySetup): MemoryView {
  return { dir: memory.dir, judges: dreamer.judges, ...dreamer.status() };
}

export function memoryRoutes(setup: MemorySetup): Hono {
  const app = new Hono();
  app.get('/', (c) => c.json(memoryView(setup)));
  app.put('/schedule', async (c) => {
    const body = scheduleBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad-body' }, 400);
    setup.dreamer.setHour(body.data.hour);
    return c.json(memoryView(setup));
  });
  return app;
}
