import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { factViews, noteView, sessionDays, sessionLines } from '../../../wrapper/memory/contents.ts';
import { Dreamer } from '../../../wrapper/memory/dreamer.ts';
import { Memory, MEMORY_MAX_CHARS, noteLength } from '../../../wrapper/memory/memory.ts';
import { memoryRoutes } from '../../../wrapper/memory/routes.ts';

const folders: string[] = [];
afterEach(() => {
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true });
});

function memoryOn(day: string): { memory: Memory; at: (time: string) => void } {
  const made = mkdtempSync(join(tmpdir(), 'jarvis-contents-'));
  folders.push(made);
  const clock = { now: new Date(`${day}T12:00:00`) };
  return {
    memory: new Memory(made, { now: () => clock.now, git: false }),
    at: (time) => {
      clock.now = new Date(time);
    },
  };
}

function said(memory: Memory): string {
  const tea = memory.log({ kind: 'message', speaker: 'user', text: 'I drink green tea.', conversation: 'a' });
  memory.log({ kind: 'tool', tool: 'rg', args: { pattern: 'tea' } });
  memory.log({ kind: 'message', speaker: 'assistant', text: 'Noted.', conversation: 'a' });
  return tea;
}

describe('what the settings window shows of the memory', () => {
  it('shows MEMORY.md with its length and the most it holds', () => {
    const { memory } = memoryOn('2026-12-06');
    memory.write('MEMORY.md', '# User\n\n- Drinks tea.\n');
    expect(noteView(memory)).toEqual({
      text: '# User\n\n- Drinks tea.\n',
      length: noteLength('# User\n\n- Drinks tea.\n'),
      max: MEMORY_MAX_CHARS,
    });
  });

  it('shows each fact with its strength and the words or document it came from', () => {
    const { memory } = memoryOn('2026-12-06');
    const tea = said(memory);
    const fact = { s: 10, d: 5, date: '2026-12-06', lastUsed: '2026-12-06' };
    memory.writeFact({
      ...fact,
      name: 'tea.md',
      kind: 'procedural',
      source: [tea, 'log/2026-12-06.jsonl#L99'],
      text: 'The user drinks green tea.',
    });
    memory.writeFact({
      ...fact,
      name: 'home.md',
      kind: 'semantic',
      source: ['import:notes/me.md'],
      text: 'Home is Himeji.',
    });
    const views = factViews(memory);
    expect(views.map((view) => view.name).sort()).toEqual(['home.md', 'tea.md']);
    const teaView = views.find((view) => view.name === 'tea.md');
    expect(teaView).toMatchObject({ kind: 'procedural', text: 'The user drinks green tea.', lastUsed: '2026-12-06' });
    expect(teaView?.strength).toBeCloseTo(1);
    expect(teaView?.said).toEqual([{ at: expect.any(String), speaker: 'user', text: 'I drink green tea.' }]);
    expect(views.find((view) => view.name === 'home.md')?.said).toEqual([{ document: 'notes/me.md' }]);
  });

  it('lists the days said newest first, and only what the user and Jarvis said on each', () => {
    const { memory, at } = memoryOn('2026-12-05');
    memory.log({ kind: 'message', speaker: 'user', text: 'Hello.' });
    at('2026-12-06T09:00:00');
    said(memory);
    expect(sessionDays(memory)).toEqual(['2026-12-06', '2026-12-05']);
    expect(sessionLines(memory, '2026-12-06').map(({ speaker, text }) => [speaker, text])).toEqual([
      ['user', 'I drink green tea.'],
      ['assistant', 'Noted.'],
    ]);
    expect(sessionLines(memory, '2026-12-01')).toEqual([]);
  });

  it('serves them to the app, and no day that is not in the log', async () => {
    const { memory } = memoryOn('2026-12-06');
    said(memory);
    const routes = memoryRoutes({
      memory,
      dreamer: new Dreamer({ memory, store: { setting: () => null, setSetting: () => {} }, judge: undefined }),
    });
    expect(await (await routes.request('/note')).json()).toMatchObject({ max: MEMORY_MAX_CHARS });
    expect(await (await routes.request('/facts')).json()).toEqual({ facts: [] });
    expect(await (await routes.request('/sessions')).json()).toEqual({ days: ['2026-12-06'] });
    expect(((await (await routes.request('/sessions/2026-12-06')).json()) as { lines: unknown[] }).lines).toHaveLength(
      2,
    );
    expect((await routes.request('/sessions/2026-12-01')).status).toBe(404);
    expect((await routes.request('/sessions/..%2Fsecrets')).status).toBe(404);
  });
});
