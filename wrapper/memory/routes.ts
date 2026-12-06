import { Hono } from 'hono';
import { z } from 'zod';

import { originOf } from './documents.ts';
import { type Dreamer, FolderRefused, type ImportFolders } from './dreamer.ts';
import type { Memory } from './memory.ts';

export interface MemorySetup {
  memory: Memory;
  folders: ImportFolders;
  dreamer: Dreamer;
}

export interface MemoryView {
  dir: string;
  folders: { path: string; name: string }[];
  daysWaiting: number;
  documentsWaiting: number;
  dreaming: boolean;
  lastDream: string | null;
}

const PATH = z.string().trim().min(1).max(4_096);
const addBody = z.strictObject({ path: PATH });
const changeBody = z.strictObject({ before: PATH, path: PATH });

export function memoryView({ memory, folders, dreamer }: MemorySetup): MemoryView {
  let status: ReturnType<Dreamer['status']> | null = null;
  try {
    status = dreamer.status();
  } catch (error) {
    console.error(`[jarvis] memory: ${(error as Error).message}`);
  }
  return {
    dir: memory.dir,
    folders: folders.list().map((path) => ({ path, name: originOf(path) })),
    daysWaiting: status?.days_waiting.length ?? 0,
    documentsWaiting: status?.documents_waiting.length ?? 0,
    dreaming: status?.running ?? false,
    lastDream: status?.last_dream ?? null,
  };
}

export function memoryRoutes(setup: MemorySetup): Hono {
  const app = new Hono();
  const changed = (change: () => void) => {
    try {
      change();
    } catch (error) {
      if (error instanceof FolderRefused) return error.problem;
      throw error;
    }
    void setup.dreamer.dream();
    return null;
  };
  app.get('/', (c) => c.json(memoryView(setup)));
  app.post('/folders', async (c) => {
    const body = addBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad-body' }, 400);
    const problem = changed(() => setup.folders.add(body.data.path));
    return problem ? c.json({ error: problem }, 400) : c.json(memoryView(setup));
  });
  app.put('/folders', async (c) => {
    const body = changeBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad-body' }, 400);
    const problem = changed(() => setup.folders.replace(body.data.before, body.data.path));
    return problem ? c.json({ error: problem }, 400) : c.json(memoryView(setup));
  });
  app.delete('/folders', async (c) => {
    const body = addBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: 'bad-body' }, 400);
    try {
      setup.folders.remove(body.data.path);
    } catch (error) {
      if (error instanceof FolderRefused) return c.json({ error: error.problem }, 404);
      throw error;
    }
    return c.json(memoryView(setup));
  });
  return app;
}
