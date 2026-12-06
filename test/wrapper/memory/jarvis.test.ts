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
import { DEFAULT_DREAM_HOUR, Dreamer, fullPath, type Judge, keptMemoryDir } from '../../../wrapper/memory/dreamer.ts';
import { Memory } from '../../../wrapper/memory/memory.ts';
import { memoryRoutes } from '../../../wrapper/memory/routes.ts';
import {
  MEMORY_EDIT_TOOL,
  MEMORY_IMPORT_TOOL,
  MEMORY_READ_TOOL,
  MEMORY_SEARCH_TOOL,
  registerMemoryTools,
} from '../../../wrapper/memory/tools.ts';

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
    const put = (body: unknown) =>
      routes.request('/schedule', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect(await (await put({ hour: 22 })).json()).toMatchObject({ hour: 22 });
    expect(await (await put({ hour: null })).json()).toMatchObject({ hour: null });
    expect((await put({ hour: 24 })).status).toBe(400);
    expect(await (await put({ nope: 1 })).json()).toEqual({ error: 'bad-body' });
  });

  it('move the memory to another folder the user picks, and keep it there', async () => {
    const { memory } = memoryOn('2026-12-01');
    const kept = store();
    const dreamer = new Dreamer({ memory, store: kept, judge: teaFact });
    const routes = memoryRoutes({ memory, dreamer });
    const move = (dir: string) =>
      routes.request('/dir', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dir }),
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

    expect(await (await move(` ${next} `)).json()).toMatchObject({ dir: next });
    expect(memory.dir).toBe(next);
    expect(keptMemoryDir(kept)).toBe(next);
    expect(readFileSync(join(next, 'MEMORY.md'), 'utf8')).not.toBe('');
    memory.log({ kind: 'message', speaker: 'user', text: 'after the move' });
    expect(readFileSync(join(next, 'log', '2026-12-01.jsonl'), 'utf8')).toContain('after the move');
    expect(readFileSync(join(before, 'log', '2026-12-01.jsonl'), 'utf8')).not.toContain('after the move');
    expect(fullPath('~/memory')).toBe(join(homedir(), 'memory'));
  });

  it('bring in what the user asks for in their own words, and pass their words to dreaming', async () => {
    const { memory } = memoryOn('2026-12-01');
    const notes = pages();
    const said: JudgeRequest[] = [];
    let named: string[] = [];
    const dreamer = new Dreamer({
      memory,
      store: store(),
      judge: async (request) => {
        said.push(request);
        return request.system.includes('List every path') ? { paths: named } : teaFact(request);
      },
    });
    const routes = memoryRoutes({ memory, dreamer });
    const ask = (prompt: string) =>
      routes.request('/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt }),
      });
    const request = `Bring in ${notes} and ${join(notes, 'gone')}, only what is about me`;

    expect(await (await quietly(async () => ask('hello'))).json()).toEqual({ error: 'no-path' });
    expect(await (await ask('')).json()).toEqual({ error: 'bad-body' });
    named = [notes, join(notes, 'gone'), 'notes'];
    await quietly(async () => {
      expect(await (await ask(request)).json()).toMatchObject({
        importing: 1,
        running: true,
        imported: [
          { path: notes, documents: 1 },
          { path: join(notes, 'gone'), error: 'missing' },
          { path: 'notes', error: 'not-absolute' },
        ],
      });
      while (dreamer.status().running) await new Promise((resolve) => setTimeout(resolve, 5));
    });
    expect(said[1]?.prompt).toContain(request);
    expect(said[2]?.prompt).toContain(request);
    expect(factsIn(memory)).toContain('The user drinks green tea every morning.');
    named = [notes];
    expect(await (await ask(request)).json()).toMatchObject({
      importing: 0,
      imported: [{ path: notes, documents: 0 }],
    });
    const judgeless = memoryRoutes({ memory, dreamer: new Dreamer({ memory, store: store(), judge: undefined }) });
    const refused = await quietly(async () =>
      judgeless.request('/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: request }),
      }),
    );
    expect(await refused.json()).toEqual({ error: 'no-judge' });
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
