import { type Context, Hono } from 'hono';
import { z } from 'zod';

import { factViews, isDay, noteView, sessionDays, sessionLines } from './contents.ts';
import { DREAM_HOURS, type Dreamer, type DreamerStatus, Refused } from './dreamer.ts';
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

const dirBody = z.strictObject({ dir: z.string().trim().min(1).max(4_096) });

export function memoryView({ memory, dreamer }: MemorySetup): MemoryView {
  return { dir: memory.dir, judges: dreamer.judges, ...dreamer.status() };
}

export function memoryRoutes(setup: MemorySetup): Hono {
  const app = new Hono();
  app.get('/', (c) => c.json(memoryView(setup)));
  app.get('/note', (c) => c.json(noteView(setup.memory)));
  app.get('/facts', (c) => c.json({ facts: factViews(setup.memory) }));
  app.get('/sessions', (c) => c.json({ days: sessionDays(setup.memory) }));
  app.get('/sessions/:day', (c) => {
    const day = c.req.param('day');
    if (!isDay(day) || !sessionDays(setup.memory).includes(day)) return c.json({ error: 'no-such-day' }, 404);
    return c.json({ lines: sessionLines(setup.memory, day) });
  });
  app.put('/schedule', async (c) => {
    const body = scheduleBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad-body' }, 400);
    setup.dreamer.setHour(body.data.hour);
    return c.json(memoryView(setup));
  });
  app.put('/dir', async (c) => {
    const body = dirBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad-body' }, 400);
    return refusing(c, () => setup.dreamer.moveTo(body.data.dir));
  });
  function refusing(c: Context, run: () => void) {
    try {
      run();
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      console.error(`[jarvis] memory: ${error.message}`);
      return c.json({ error: error.reason }, 409);
    }
    return c.json(memoryView(setup));
  }
  return app;
}
