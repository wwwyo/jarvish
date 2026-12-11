import { Hono } from 'hono';

import { factViews, isDay, noteView, sessionDays, sessionLines } from './contents.ts';
import type { Dreamer, DreamerStatus } from './dreamer.ts';
import type { Memory } from './memory.ts';

export interface MemorySetup {
  memory: Memory;
  dreamer: Dreamer;
}

export type MemoryView = { dir: string; judges: boolean } & DreamerStatus;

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
  return app;
}
