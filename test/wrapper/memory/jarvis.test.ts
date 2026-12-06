import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it } from 'vitest';

import type { JudgeRequest } from '../../../wrapper/harness.ts';
import { Dreamer, FolderRefused, ImportFolders, MAX_FOLDERS } from '../../../wrapper/memory/dreamer.ts';
import { Memory } from '../../../wrapper/memory/memory.ts';
import { memoryRoutes } from '../../../wrapper/memory/routes.ts';
import {
  MEMORY_EDIT_TOOL,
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

function memoryOn(day: string): { memory: Memory; at: (time: string) => void } {
  const clock = { now: new Date(`${day}T12:00:00`) };
  return {
    memory: new Memory(folder(), { now: () => clock.now, git: false }),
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

describe('the folders the user brings into the memory', () => {
  it('are added, moved and removed, each once and by its full path', () => {
    const imports = new ImportFolders(store());
    const notes = pages();
    const other = join(folder(), 'other');
    mkdirSync(other);
    imports.add(notes);
    expect(imports.sources()).toEqual([{ origin: 'notes', from: notes }]);
    expect(() => imports.add(notes)).toThrow(FolderRefused);
    expect(() => imports.add('notes')).toThrow('not-absolute');
    expect(() => imports.add(join(other, 'missing'))).toThrow('missing');
    imports.replace(notes, other);
    expect(imports.list()).toEqual([other]);
    expect(() => imports.replace(notes, other)).toThrow('unknown');
    imports.remove(other);
    expect(imports.list()).toEqual([]);
    expect(() => imports.remove(other)).toThrow('unknown');
  });

  it('never share a name, since a fact cites its folder by name', () => {
    const imports = new ImportFolders(store());
    imports.add(pages());
    expect(() => imports.add(pages())).toThrow('same-name');
  });

  it(`stop at ${MAX_FOLDERS}`, () => {
    const imports = new ImportFolders(store());
    for (let i = 0; i < MAX_FOLDERS; i++) {
      const each = join(folder(), `f${i}`);
      mkdirSync(each);
      imports.add(each);
    }
    const more = join(folder(), 'more');
    mkdirSync(more);
    expect(() => imports.add(more)).toThrow('full');
  });

  it('leave out a folder that is gone, so the days still dream', () => {
    const imports = new ImportFolders(store());
    const notes = pages();
    imports.add(notes);
    rmSync(notes, { recursive: true });
    expect(imports.list()).toEqual([notes]);
    expect(imports.sources()).toEqual([]);
  });
});

describe('dreaming in Jarvis', () => {
  it("judges every waiting day and document with the harness, then waits for today's", async () => {
    const { memory, at } = memoryOn('2026-12-01');
    memory.log({ kind: 'message', speaker: 'user', text: 'My sister is Aya.' });
    at('2026-12-02T09:00:00');
    const imports = new ImportFolders(store());
    imports.add(pages());
    const asked: JudgeRequest[] = [];
    const dreamer = new Dreamer({
      memory,
      folders: () => imports.sources(),
      judge: async (request) => {
        asked.push(request);
        return request.prompt.includes('My sister is Aya.')
          ? { add: [{ text: "The user's sister is Aya.", kind: 'semantic', source: ['log/2026-12-01.jsonl#L1'] }] }
          : {
              add: [
                {
                  text: 'The user drinks green tea every morning.',
                  kind: 'procedural',
                  source: ['import:notes/life/me.md'],
                },
              ],
            };
      },
    });
    expect(dreamer.status()).toMatchObject({ days_waiting: ['2026-12-01'], documents_waiting: ['notes/life/me.md'] });
    await dreamer.dream();
    expect(asked).toHaveLength(2);
    expect(asked[0]?.schema).toMatchObject({ type: 'object' });
    expect(asked[0]?.schema.$schema).toBeUndefined();
    expect(dreamer.status()).toMatchObject({ days_waiting: [], documents_waiting: [], running: false });
    const facts = readdirSync(join(memory.dir, 'facts')).map((name) =>
      readFileSync(join(memory.dir, 'facts', name), 'utf8'),
    );
    expect(facts.join('\n')).toContain("The user's sister is Aya.");
    expect(facts.join('\n')).toContain('import:notes/life/me.md');
    await dreamer.dream();
    expect(asked).toHaveLength(2);
  });

  it('judges a refused plan once more with the reason, then gives the day up for now', async () => {
    const { memory, at } = memoryOn('2026-12-01');
    memory.log({ kind: 'message', speaker: 'user', text: 'hello' });
    at('2026-12-02T09:00:00');
    const asked: string[] = [];
    const said: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void said.push(args.join(' '));
    try {
      const dreamer = new Dreamer({
        memory,
        folders: () => [],
        judge: async ({ prompt }) => {
          asked.push(prompt);
          return { add: [{ text: 'x', kind: 'other' }] };
        },
      });
      await dreamer.dream();
      expect(asked).toHaveLength(2);
      expect(asked[1]).toContain('Your last plan was refused');
      expect(said.join('\n')).toContain('dreaming stopped');
      expect(dreamer.status()).toMatchObject({ days_waiting: ['2026-12-01'], running: false });
    } finally {
      console.error = original;
    }
  });

  it('gives up on a document whose plan stays refused and goes on to the next', async () => {
    const { memory } = memoryOn('2026-12-01');
    const notes = pages();
    writeFileSync(join(notes, 'life', 'tea.md'), '# Tea\n\nI like sencha.\n');
    const said: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void said.push(args.join(' '));
    try {
      const dreamer = new Dreamer({
        memory,
        folders: () => [{ origin: 'notes', from: notes }],
        judge: async ({ prompt }) =>
          prompt.includes('I drink green tea')
            ? { add: [{ text: 'x', kind: 'other' }] }
            : { add: [{ text: 'The user likes sencha.', kind: 'semantic', source: ['import:notes/life/tea.md'] }] },
      });
      await dreamer.dream();
      expect(said.join('\n')).toContain('gave up on notes/life/me.md');
      expect(dreamer.status()).toMatchObject({ documents_waiting: ['notes/life/me.md'], running: false });
    } finally {
      console.error = original;
    }
  });

  it('does nothing without a harness that judges', async () => {
    const { memory } = memoryOn('2026-12-01');
    const dreamer = new Dreamer({ memory, folders: () => [], judge: undefined });
    dreamer.start();
    await dreamer.dream();
    dreamer.stop();
    expect(dreamer.status().running).toBe(false);
  });
});

describe('the memory routes', () => {
  function app() {
    const { memory } = memoryOn('2026-12-01');
    const imports = new ImportFolders(store());
    const dreamer = new Dreamer({ memory, folders: () => imports.sources(), judge: undefined });
    return { routes: memoryRoutes({ memory, folders: imports, dreamer }), memory };
  }
  const send = (routes: ReturnType<typeof memoryRoutes>, method: string, body: unknown) =>
    routes.request('/folders', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('show the memory and change its folders, answering why a change was refused', async () => {
    const { routes, memory } = app();
    expect(await (await routes.request('/')).json()).toEqual({
      dir: memory.dir,
      folders: [],
      daysWaiting: 0,
      documentsWaiting: 0,
      dreaming: false,
      lastDream: null,
    });
    const notes = pages();
    const added = await send(routes, 'POST', { path: notes });
    expect(await added.json()).toMatchObject({ folders: [{ path: notes, name: 'notes' }], documentsWaiting: 1 });
    const refused = await send(routes, 'POST', { path: notes });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: 'added' });
    expect((await send(routes, 'POST', { path: 'relative' })).status).toBe(400);
    expect(await (await send(routes, 'POST', { nope: 1 })).json()).toEqual({ error: 'bad-body' });
    const moved = join(folder(), 'moved');
    mkdirSync(moved);
    expect(await (await send(routes, 'PUT', { before: notes, path: moved })).json()).toMatchObject({
      folders: [{ path: moved, name: 'moved' }],
    });
    expect(await (await send(routes, 'DELETE', { path: moved })).json()).toMatchObject({ folders: [] });
    expect((await send(routes, 'DELETE', { path: moved })).status).toBe(404);
  });
});

describe("the memory's MCP tools", () => {
  async function client(memory: Memory): Promise<Client> {
    const server = new McpServer({ name: 'jarvis', version: '0' });
    registerMemoryTools(server, memory);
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
    const tools = await client(memory);
    const listed = (await tools.listTools()).tools.map((tool) => tool.name);
    expect(listed).toEqual([MEMORY_SEARCH_TOOL, MEMORY_READ_TOOL, MEMORY_EDIT_TOOL]);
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
});
