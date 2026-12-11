import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it } from 'vitest';

import type { JudgeRequest } from '../../../wrapper/harness.ts';
import { MAX_DOCUMENTS } from '../../../wrapper/memory/documents.ts';
import { daysToDream } from '../../../wrapper/memory/dream.ts';
import {
  DEFAULT_DREAM_HOUR,
  Dreamer,
  type DreamJob,
  type DreamProgress,
  fullPath,
  type Judge,
  keptMemoryDir,
} from '../../../wrapper/memory/dreamer.ts';
import { Memory } from '../../../wrapper/memory/memory.ts';
import { memoryRoutes } from '../../../wrapper/memory/routes.ts';
import {
  MEMORY_EDIT_TOOL,
  MEMORY_IMPORT_TOOL,
  MEMORY_READ_TOOL,
  MEMORY_SEARCH_TOOL,
  registerMemoryTools,
} from '../../../wrapper/memory/tools.ts';
import { ledger, ledgerRoutes } from '../../../wrapper/setting-ledger.ts';
import { wordsFor } from '../../../wrapper/words/index.ts';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), 'jarvis-memory-'));
  folders.push(made);
  return made;
}

function store() {
  const kept = new Map<string, string>();
  return {
    setting: (key: string) => kept.get(key) ?? null,
    setSetting: (key: string, value: string) => void kept.set(key, value),
  };
}

function memoryOn(day: string): { memory: Memory; at: (time: string) => void; now: () => Date } {
  const clock = { now: new Date(`${day}T12:00:00`) };
  return {
    memory: new Memory(folder(), { now: () => clock.now, git: false }),
    now: () => clock.now,
    at: (time) => {
      clock.now = new Date(time);
    },
  };
}

function pages(): string {
  const root = folder();
  const notes = join(root, 'notes');
  mkdirSync(join(notes, 'life'), { recursive: true });
  writeFileSync(join(notes, 'life', 'me.md'), '# Me\n\nI drink green tea every morning.\n');
  writeFileSync(join(notes, 'image.png'), 'not text');
  return notes;
}

async function quietly<T>(run: (said: string[]) => Promise<T>): Promise<T> {
  const said: string[] = [];
  const original = console.error;
  const originalLog = console.log;
  console.error = (...args: unknown[]) => void said.push(args.join(' '));
  console.log = () => {};
  try {
    return await run(said);
  } finally {
    console.error = original;
    console.log = originalLog;
  }
}

const teaFact: Judge = async () => ({
  add: [{ text: 'The user drinks green tea every morning.', kind: 'procedural', source: ['import:notes/life/me.md'] }],
});

function factsIn(memory: Memory): string {
  return readdirSync(join(memory.dir, 'facts'))
    .map((name) => readFileSync(join(memory.dir, 'facts', name), 'utf8'))
    .join('\n');
}

describe('dreaming in Jarvis', () => {
  it("judges every waiting day with the harness, then waits for today's", async () => {
    const { memory, at } = memoryOn('2026-12-01');
    memory.log({ kind: 'message', speaker: 'user', text: 'My sister is Aya.' });
    at('2026-12-02T09:00:00');
    const asked: JudgeRequest[] = [];
    const dreamer = new Dreamer({
      memory,
      store: store(),
      judge: async (request) => {
        asked.push(request);
        return { add: [{ text: "The user's sister is Aya.", kind: 'semantic', source: ['log/2026-12-01.jsonl#L1'] }] };
      },
    });
    expect(daysToDream(memory)).toHaveLength(1);
    expect(dreamer.status()).toMatchObject({ importing: 0 });
    await quietly(() => dreamer.dream());
    expect(asked).toHaveLength(1);
    expect(asked[0]?.schema).toMatchObject({ type: 'object' });
    expect(asked[0]?.schema.$schema).toBeUndefined();
    expect(daysToDream(memory)).toHaveLength(0);
    expect(dreamer.status()).toMatchObject({ running: false });
    expect(factsIn(memory)).toContain("The user's sister is Aya.");
    await quietly(() => dreamer.dream());
    expect(asked).toHaveLength(1);
  });

  it('judges a refused plan once more with the reason, then gives the day up for now', async () => {
    const { memory, at } = memoryOn('2026-12-01');
    memory.log({ kind: 'message', speaker: 'user', text: 'hello' });
    at('2026-12-02T09:00:00');
    const asked: string[] = [];
    const dreamer = new Dreamer({
      memory,
      store: store(),
      judge: async ({ prompt }) => {
        asked.push(prompt);
        return { add: [{ text: 'x', kind: 'other' }] };
      },
    });
    const said = await quietly(async (said) => {
      await dreamer.dream();
      return said;
    });
    expect(asked).toHaveLength(2);
    expect(asked[1]).toContain('Your last plan was refused');
    expect(said.join('\n')).toContain('dreaming stopped');
    expect(daysToDream(memory)).toHaveLength(1);
    expect(dreamer.status()).toMatchObject({ running: false });
  });

  it("dreams a document with the user's words on what to keep beside it", async () => {
    const { memory } = memoryOn('2026-12-01');
    const asked: string[] = [];
    const dreamer = new Dreamer({
      memory,
      store: store(),
      judge: async (request) => {
        asked.push(request.prompt);
        return teaFact(request);
      },
    });
    await quietly(async () => {
      dreamer.bringIn(pages(), 'only what is about me');
      while (dreamer.status().running) await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(asked[0]).toContain('only what is about me');
    expect(factsIn(memory)).toContain('The user drinks green tea every morning.');
  });

  it('brings in the documents of a folder it is given, once each', async () => {
    const { memory } = memoryOn('2026-12-01');
    const notes = pages();
    const dreamer = new Dreamer({ memory, store: store(), judge: teaFact });
    expect(dreamer.bringIn(notes)).toEqual({ origin: 'notes', documents: 1 });
    expect(dreamer.status()).toMatchObject({ importing: 1 });
    await quietly(() => dreamer.dream());
    expect(dreamer.status()).toMatchObject({ importing: 0, running: false });
    expect(factsIn(memory)).toContain('import:notes/life/me.md');
    expect(dreamer.bringIn(notes)).toEqual({ origin: 'notes', documents: 0 });
  });

  it('gives up on a document whose plan stays refused and goes on to the next', async () => {
    const { memory } = memoryOn('2026-12-01');
    const notes = pages();
    writeFileSync(join(notes, 'life', 'tea.md'), '# Tea\n\nI like sencha.\n');
    const dreamer = new Dreamer({
      memory,
      store: store(),
      judge: async ({ prompt }) =>
        prompt.includes('I drink green tea')
          ? { add: [{ text: 'x', kind: 'other' }] }
          : { add: [{ text: 'The user likes sencha.', kind: 'semantic', source: ['import:notes/life/tea.md'] }] },
    });
    const said = await quietly(async (said) => {
      dreamer.bringIn(notes);
      await dreamer.dream();
      return said;
    });
    expect(said.join('\n')).toContain('gave up on notes/life/me.md');
    expect(factsIn(memory)).toContain('The user likes sencha.');
    expect(dreamer.status()).toMatchObject({ importing: 0, running: false });
  });

  it('takes only a full path of at most a set number of documents, and only with a harness that judges', () => {
    const { memory } = memoryOn('2026-12-01');
    const many = folder();
    for (let index = 0; index <= MAX_DOCUMENTS; index++) writeFileSync(join(many, `${index}.md`), 'x');
    expect(() => new Dreamer({ memory, store: store(), judge: teaFact }).bringIn(many)).toThrow(/at most/);
    expect(() => new Dreamer({ memory, store: store(), judge: teaFact }).bringIn('notes')).toThrow(/absolute/);
    expect(() => new Dreamer({ memory, store: store(), judge: undefined }).bringIn(pages())).toThrow(/Claude Code/);
  });

  it('dreams the days once a day at the hour picked, catching up after a sleep', async () => {
    const { memory, at, now } = memoryOn('2026-12-01');
    memory.log({ kind: 'message', speaker: 'user', text: 'hello' });
    let judged = 0;
    const dreamer = new Dreamer({
      memory,
      store: store(),
      now,
      judge: async () => {
        judged += 1;
        return { add: [] };
      },
    });
    const tick = async (time: string) => {
      at(time);
      await quietly(async () => {
        dreamer.checkSchedule();
        await dreamer.dream();
      });
    };
    expect(dreamer.hour()).toBe(DEFAULT_DREAM_HOUR);
    at('2026-12-02T02:00:00');
    dreamer.start();
    dreamer.stop();
    expect(judged).toBe(0);
    await tick('2026-12-02T03:00:00');
    expect(judged).toBe(1);
    at('2026-12-02T12:00:00');
    memory.log({ kind: 'message', speaker: 'user', text: 'again' });
    await tick('2026-12-04T10:00:00');
    expect(judged).toBe(2);
    at('2026-12-04T12:00:00');
    memory.log({ kind: 'message', speaker: 'user', text: 'today' });
    dreamer.setHour(null);
    at('2026-12-05T09:00:00');
    dreamer.checkSchedule();
    expect(daysToDream(memory)).toHaveLength(1);
    expect(dreamer.status()).toMatchObject({ hour: null, running: false });
    dreamer.setHour(8);
    await tick('2026-12-05T09:00:00');
    expect(judged).toBe(3);
    expect(daysToDream(memory)).toHaveLength(0);
    expect(dreamer.status()).toMatchObject({ hour: 8 });
    expect(() => dreamer.setHour(24)).toThrow();
  });
});

interface Followed {
  job: DreamJob;
  steps: string[];
  ended: { state: string; report: string }[];
}

function follow(): { jobs: Followed[]; track: (job: DreamJob) => DreamProgress } {
  const jobs: Followed[] = [];
  return {
    jobs,
    track: (job) => {
      const followed: Followed = { job, steps: [], ended: [] };
      jobs.push(followed);
      return {
        id: `0000000${jobs.length}`,
        step: (label) => void followed.steps.push(label),
        end: (state, report) => void followed.ended.push({ state, report }),
      };
    },
  };
}

async function settled(dreamer: Dreamer): Promise<void> {
  while (dreamer.status().running) await new Promise((resolve) => setTimeout(resolve, 5));
}

describe('dreaming as work the user can follow', () => {
  it('follows a bringing-in document by document, and says how it ended', async () => {
    const { memory } = memoryOn('2026-12-01');
    const notes = pages();
    writeFileSync(join(notes, 'life', 'tea.md'), '# Tea\n\nI like sencha.\n');
    const { jobs, track } = follow();
    const dreamer = new Dreamer({
      memory,
      store: store(),
      track,
      judge: async ({ prompt }) =>
        prompt.includes('I drink green tea')
          ? { add: [{ text: 'x', kind: 'other' }] }
          : { add: [{ text: 'The user likes sencha.', kind: 'semantic', source: ['import:notes/life/tea.md'] }] },
    });
    await quietly(async () => {
      expect(dreamer.bringIn(notes, 'only tea', 'c1')).toEqual({ origin: 'notes', documents: 2, work: '00000001' });
      await settled(dreamer);
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.job).toMatchObject({ kind: 'import', conversationId: 'c1', origin: 'notes', total: 2 });
    expect(jobs[0]?.job.task).toContain('only tea');
    expect(jobs[0]?.steps).toEqual(['notes/life/me.md', 'notes/life/tea.md']);
    expect(jobs[0]?.ended).toEqual([
      {
        state: 'done',
        report:
          'Brought in 1 of 2 documents as import:notes/… (1 facts added, 0 overwritten). Dreaming gave up on 1 for now: notes/life/me.md.',
      },
    ]);
    expect(dreamer.bringIn(notes)).toEqual({ origin: 'notes', documents: 1, work: '00000002' });
    await quietly(() => settled(dreamer));
  });

  it('stops a bringing-in after the document it is on', async () => {
    const { memory } = memoryOn('2026-12-01');
    const notes = pages();
    writeFileSync(join(notes, 'life', 'tea.md'), '# Tea\n\nI like sencha.\n');
    const { jobs, track } = follow();
    let judged = 0;
    const dreamer = new Dreamer({
      memory,
      store: store(),
      track,
      judge: async (request) => {
        judged++;
        jobs[0]?.job.stop();
        return teaFact(request);
      },
    });
    await quietly(async () => {
      dreamer.bringIn(notes);
      await settled(dreamer);
    });
    expect(judged).toBe(1);
    expect(jobs[0]?.ended).toMatchObject([{ state: 'stopped', report: expect.stringContaining('Brought in 1 of 2') }]);
    expect(dreamer.status()).toMatchObject({ importing: 0 });
  });

  it('follows the days it dreams, and leaves no work when no day waits', async () => {
    const { memory, at } = memoryOn('2026-12-01');
    memory.log({ kind: 'message', speaker: 'user', text: 'My sister is Aya.' });
    at('2026-12-02T09:00:00');
    const { jobs, track } = follow();
    const dreamer = new Dreamer({
      memory,
      store: store(),
      track,
      judge: async () => ({
        add: [{ text: "The user's sister is Aya.", kind: 'semantic', source: ['log/2026-12-01.jsonl#L1'] }],
      }),
    });
    await quietly(() => dreamer.dream());
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.job).toMatchObject({ kind: 'dreaming', total: 1 });
    expect(jobs[0]?.steps).toEqual(['2026-12-01']);
    expect(jobs[0]?.ended).toEqual([{ state: 'done', report: 'Dreamed 1 of 1 days (1 facts added, 0 overwritten).' }]);
    await quietly(() => dreamer.dream());
    expect(jobs).toHaveLength(1);
  });

  it('says where the days stopped when dreaming fails', async () => {
    const { memory, at } = memoryOn('2026-12-01');
    memory.log({ kind: 'message', speaker: 'user', text: 'hello' });
    at('2026-12-02T09:00:00');
    const { jobs, track } = follow();
    const dreamer = new Dreamer({
      memory,
      store: store(),
      track,
      judge: async () => ({ add: [{ text: 'x', kind: 'other' }] }),
    });
    await quietly(() => dreamer.dream());
    expect(jobs[0]?.ended).toMatchObject([
      {
        state: 'failed',
        report: expect.stringContaining('Dreamed 0 of 1 days (0 facts added, 0 overwritten). It stopped at 2026-12-01'),
      },
    ]);
  });
});

function settingRoutes(memory: Parameters<typeof memoryRoutes>[0]) {
  const language = { language: () => 'en' as const, setLanguage: () => undefined };
  return ledgerRoutes({
    ledger: () => ledger({ language, memory }),
    words: () => wordsFor('en'),
    changed: () => undefined,
  });
}

describe('the memory routes', () => {
  it('show the memory and its schedule, and change the hour', async () => {
    const { memory } = memoryOn('2026-12-01');
    const dreamer = new Dreamer({ memory, store: store(), judge: teaFact });
    const routes = memoryRoutes({ memory, dreamer });
    expect(await (await routes.request('/')).json()).toEqual({
      dir: memory.dir,
      judges: true,
      hour: DEFAULT_DREAM_HOUR,
      lastDream: null,
      importing: 0,
      running: false,
    });
    const settings = settingRoutes({ memory, dreamer });
    const put = (body: unknown) =>
      settings.request('/dream_hour', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect(await (await put({ value: 22 })).json()).toEqual({ value: 22 });
    expect(await (await routes.request('/')).json()).toMatchObject({ hour: 22 });
    expect(await (await put({ value: null })).json()).toEqual({ value: null });
    expect((await put({ value: 24 })).status).toBe(400);
    expect(await (await put({ nope: 1 })).json()).toEqual({ error: 'bad-value' });
  });

  it('move the memory to another folder the user picks, and keep it there', async () => {
    const { memory } = memoryOn('2026-12-01');
    const kept = store();
    const dreamer = new Dreamer({ memory, store: kept, judge: teaFact });
    const settings = settingRoutes({ memory, dreamer });
    const move = (dir: string) =>
      settings.request('/memory_folder', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ value: dir }),
      });
    const before = memory.dir;
    memory.log({ kind: 'message', speaker: 'user', text: 'before the move' });
    const next = join(folder(), 'memory');

    const relative = await move('memory');
    expect(relative.status).toBe(409);
    expect(await relative.json()).toEqual({ error: 'not-absolute' });
    const file = join(folder(), 'a-file');
    writeFileSync(file, 'x');
    expect(await (await quietly(async () => move(join(file, 'memory')))).json()).toEqual({ error: 'unusable' });
    expect(memory.dir).toBe(before);
    expect(keptMemoryDir(kept)).toBeNull();

    expect(await (await move(` ${next} `)).json()).toEqual({ value: next });
    expect(memory.dir).toBe(next);
    expect(keptMemoryDir(kept)).toBe(next);
    expect(readFileSync(join(next, 'MEMORY.md'), 'utf8')).not.toBe('');
    memory.log({ kind: 'message', speaker: 'user', text: 'after the move' });
    expect(readFileSync(join(next, 'log', '2026-12-01.jsonl'), 'utf8')).toContain('after the move');
    expect(readFileSync(join(before, 'log', '2026-12-01.jsonl'), 'utf8')).not.toContain('after the move');
    expect(fullPath('~/memory')).toBe(join(homedir(), 'memory'));
  });

  it('refuse to move the memory while it dreams', async () => {
    const { memory, at } = memoryOn('2026-12-01');
    memory.log({ kind: 'message', speaker: 'user', text: 'hello' });
    at('2026-12-02T09:00:00');
    let answer: (plan: unknown) => void = () => {};
    const dreamer = new Dreamer({
      memory,
      store: store(),
      judge: () => new Promise((resolve) => (answer = resolve)),
    });
    const dreaming = quietly(() => dreamer.dream());
    expect(() => dreamer.moveTo(join(folder(), 'memory'))).toThrow(/dreaming/);
    answer({});
    await dreaming;
  });
});

describe("the memory's MCP tools", () => {
  async function client(memory: Memory, dreamer?: Dreamer): Promise<Client> {
    const server = new McpServer({ name: 'jarvis', version: '0' });
    registerMemoryTools(server, memory, dreamer);
    const [ours, theirs] = InMemoryTransport.createLinkedPair();
    await server.connect(theirs);
    const made = new Client({ name: 'test', version: '0' });
    await made.connect(ours);
    return made;
  }
  const textOf = (result: unknown) =>
    ((result as { content: { text: string }[] }).content ?? []).map((part) => part.text).join('');

  it('search, read and edit MEMORY.md, and keep each call in the raw log', async () => {
    const { memory } = memoryOn('2026-12-01');
    const tools = await client(memory, new Dreamer({ memory, store: store(), judge: teaFact }));
    const listed = (await tools.listTools()).tools.map((tool) => tool.name);
    expect(listed).toEqual([MEMORY_SEARCH_TOOL, MEMORY_READ_TOOL, MEMORY_EDIT_TOOL, MEMORY_IMPORT_TOOL]);
    for (const tool of (await tools.listTools()).tools) {
      expect(tool.description?.length ?? 0, tool.name).toBeLessThanOrEqual(100);
      for (const [name, property] of Object.entries(
        (tool.inputSchema.properties ?? {}) as Record<string, { description?: string }>,
      )) {
        expect(property.description?.length ?? 0, `${tool.name}.${name}`).toBeLessThanOrEqual(60);
      }
    }

    const edited = await tools.callTool({
      name: MEMORY_EDIT_TOOL,
      arguments: { old_string: '', new_string: '- Aya is my sister' },
    });
    expect(edited.isError).toBeFalsy();
    expect(memory.note('MEMORY.md')).toContain('Aya is my sister');
    expect(textOf(await tools.callTool({ name: MEMORY_SEARCH_TOOL, arguments: { args: ['nothing-like-this'] } }))).toBe(
      'No match. Rephrase and search again.',
    );
    expect(textOf(await tools.callTool({ name: MEMORY_READ_TOOL, arguments: { path: 'MEMORY.md' } }))).toContain('Aya');
    const outside = await tools.callTool({ name: MEMORY_READ_TOOL, arguments: { path: '../secret' } });
    expect(outside.isError).toBe(true);
    const log = readFileSync(join(memory.dir, 'log', '2026-12-01.jsonl'), 'utf8');
    expect(log).toContain('"tool":"edit"');
    expect(log).toContain('"tool":"rg"');
    expect(log).toContain('"tool":"read"');
  });

  it('bring in a file or folder the user names, and only when dreaming can run', async () => {
    const { memory } = memoryOn('2026-12-01');
    const dreamer = new Dreamer({ memory, store: store(), judge: teaFact });
    const tools = await client(memory, dreamer);
    const notes = pages();
    await quietly(async () => {
      const started = await tools.callTool({ name: MEMORY_IMPORT_TOOL, arguments: { path: notes } });
      expect(textOf(started)).toContain('import:notes/');
      await dreamer.dream();
    });
    expect(factsIn(memory)).toContain('import:notes/life/me.md');
    expect(textOf(await tools.callTool({ name: MEMORY_IMPORT_TOOL, arguments: { path: notes } }))).toContain(
      'Nothing new',
    );
    expect((await tools.callTool({ name: MEMORY_IMPORT_TOOL, arguments: { path: 'notes' } })).isError).toBe(true);
    expect(readFileSync(join(memory.dir, 'log', '2026-12-01.jsonl'), 'utf8')).toContain('"tool":"import"');
    const without = await client(memory, new Dreamer({ memory, store: store(), judge: undefined }));
    expect((await without.listTools()).tools.map((tool) => tool.name)).not.toContain(MEMORY_IMPORT_TOOL);
  });
});
