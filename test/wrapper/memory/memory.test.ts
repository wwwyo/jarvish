import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, test } from 'vitest';

import { formatFact, parseFact } from '../../../wrapper/memory/fact.ts';
import { AGAIN, EASY, GOOD, initial, retrievability, review } from '../../../wrapper/memory/fsrs.ts';
import { Memory, noteLength } from '../../../wrapper/memory/memory.ts';
import { applyNight } from '../../../wrapper/memory/night.ts';
import { Plan } from '../../../wrapper/memory/plan.ts';
import { parseRgArgs, RgUsageError } from '../../../wrapper/memory/rg.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function memoryAt(day: string, git = false) {
  const dir = mkdtempSync(join(tmpdir(), 'memory-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const clock = { now: new Date(`${day}T12:00:00`) };
  return { memory: new Memory(dir, { now: () => clock.now, git }), clock, dir };
}

const fact = (name: string, text: string, s: number, lastUsed: string) =>
  formatFact({
    name,
    kind: 'semantic',
    date: '2026-11-01',
    source: ['log/2026-11-01.jsonl#L1'],
    s,
    d: 5,
    lastUsed,
    text,
  });

test('R is 90% after S days, and falls with time', () => {
  expect(retrievability(10, 10)).toBeCloseTo(0.9, 10);
  expect(retrievability(0, 10)).toBe(1);
  expect(retrievability(30, 10)).toBeLessThan(retrievability(10, 10));
});

test('Good grows stability, Again shrinks it, Easy starts higher than Good', () => {
  const start = initial(GOOD);
  expect(initial(EASY).s).toBeGreaterThan(start.s);
  expect(review(start, start.s, GOOD).s).toBeGreaterThan(start.s);
  expect(review(start, start.s, AGAIN).s).toBeLessThan(start.s);
  expect(review(start, start.s, AGAIN).d).toBeGreaterThan(start.d);
});

test('a fact file reads back as it was written', () => {
  const text = fact('cat.md', '猫の名前はモチ', 3.7145, '2026-11-02');
  const parsed = parseFact('cat.md', text);
  expect(parsed).toMatchObject({ kind: 'semantic', source: ['log/2026-11-01.jsonl#L1'], lastUsed: '2026-11-02' });
  expect(parsed.text).toBe('猫の名前はモチ');
  expect(formatFact(parsed)).toBe(text);
});

test('rg prints ripgrep output with the most retrievable file first', () => {
  const { memory } = memoryAt('2026-12-02');
  memory.write('facts/old.md', fact('old.md', 'tomato: last summer', 3, '2026-11-01'));
  memory.write('facts/fresh.md', fact('fresh.md', 'tomato: every morning', 3, '2026-12-01'));
  expect(memory.rg(['tomato']).output).toBe(
    'facts/fresh.md:9:tomato: every morning\nfacts/old.md:9:tomato: last summer\n',
  );
  expect(memory.rg(['-l', 'TOMATO', '-i']).files).toEqual(['facts/fresh.md', 'facts/old.md']);
  expect(memory.rg(['-c', 'tomato', 'facts/old.md']).output).toBe('facts/old.md:1\n');
  expect(memory.rg(['-C1', 'every']).output).toBe('facts/fresh.md-8----\nfacts/fresh.md:9:tomato: every morning\n');
  expect(memory.rg(['-o', '-w', 'summer']).output).toBe('facts/old.md:9:summer\n');
  expect(memory.rg(['nothing']).output).toBe('');
  expect(() => memory.rg(['tomato', '../MEMORY.md'])).toThrow('facts/ and log/ only');
  expect(() => parseRgArgs(['--pre', 'sh', 'x'])).toThrow(RgUsageError);
});

test('rg also searches what was said in the raw log, after the facts, and the path says which is which', () => {
  const { memory, clock } = memoryAt('2026-12-01');
  memory.write('facts/fresh.md', fact('fresh.md', 'tomato: every morning', 3, '2026-12-01'));
  memory.log({ kind: 'message', speaker: 'user', text: 'I bought a tomato plant' });
  clock.now = new Date('2026-12-02T12:00:00');
  memory.log({ kind: 'tool', tool: 'read', args: { path: 'MEMORY.md' }, files: [] });
  memory.log({ kind: 'tool', tool: 'rg', args: ['tomato'], files: ['facts/fresh.md'] });
  memory.log({ kind: 'message', speaker: 'user', text: 'トマトは tomato' });
  memory.log({ kind: 'message', speaker: 'assistant', text: 'ok' });

  const found = memory.rg(['tomato']);
  expect(found.files).toEqual(['facts/fresh.md', 'log/2026-12-02.jsonl', 'log/2026-12-01.jsonl']);
  const lines = found.output.trimEnd().split('\n');
  expect(lines[0]).toBe('facts/fresh.md:9:tomato: every morning');
  expect(lines[1]).toMatch(/^log\/2026-12-02\.jsonl:3:\{.*"text":"トマトは tomato"\}$/);
  expect(lines[2]).toMatch(/^log\/2026-12-01\.jsonl:1:\{.*"text":"I bought a tomato plant"\}$/);
  expect(lines).toHaveLength(3);

  expect(memory.rg(['-l', 'tomato', 'log']).files).toEqual(['log/2026-12-02.jsonl', 'log/2026-12-01.jsonl']);
  expect(memory.rg(['-l', 'tomato', '-g', '*.md']).files).toEqual(['facts/fresh.md']);
  expect(memory.rg(['-c', 'tomato', 'log/2026-12-02.jsonl']).output).toBe('log/2026-12-02.jsonl:1\n');
  const context = memory.rg(['-B1', '-A1', 'トマト', 'log/2026-12-02.jsonl']).output.trimEnd().split('\n');
  expect(context.map((line) => line.slice(0, 'log/2026-12-02.jsonl:3:'.length))).toEqual([
    'log/2026-12-02.jsonl:3:',
    'log/2026-12-02.jsonl-4-',
  ]);
  expect(() => memory.rg(['tomato', 'log/2026-12-02.json'])).toThrow('facts/ and log/ only');
});

test('edit changes MEMORY.md only, and MEMORY.md stays within 8,000 characters', () => {
  const { memory, dir } = memoryAt('2026-12-02');
  memory.edit('MEMORY.md', '', '- 忘れないで: 12/05 は歯医者');
  expect(readFileSync(join(dir, 'MEMORY.md'), 'utf8')).toMatch(/- 忘れないで: 12\/05 は歯医者\n$/);
  memory.edit('MEMORY.md', '12/05', '12/06');
  expect(memory.read('MEMORY.md')).toContain('12/06 は歯医者');
  expect(() => memory.edit('NOTES.md', '', 'x')).toThrow('only MEMORY.md');
  expect(() => memory.edit('USER.md', '', 'x')).toThrow('only MEMORY.md');
  expect(() => memory.edit('MEMORY.md', 'no such words', 'x')).toThrow('not found');
  expect(() => memory.edit('MEMORY.md', '', 'あ'.repeat(8_000))).toThrow('at most 8000');
  memory.write('MEMORY.md', `# MEMORY\n\n- old\n${'あ'.repeat(9_000)}\n`);
  expect(() => memory.edit('MEMORY.md', '', '- new')).toThrow('at most 8000');
  memory.edit('MEMORY.md', '- old\n', '');
  expect(memory.note('MEMORY.md')).not.toContain('- old');
  expect(existsSync(join(dir, '.lock'))).toBe(false);
});

test('a lock left by a stopped process is taken over', () => {
  const { memory, dir } = memoryAt('2026-12-02');
  mkdirSync(join(dir, '.lock'));
  const old = new Date(Date.now() - 60_000);
  utimesSync(join(dir, '.lock'), old, old);
  expect(memory.log({ kind: 'message', speaker: 'user', text: 'a' })).toBe('log/2026-12-02.jsonl#L1');
  expect(existsSync(join(dir, '.lock'))).toBe(false);
});

test('recentConversations gives the conversations before the current one, split where each was cleared', () => {
  const { memory, clock } = memoryAt('2026-12-07');
  const say = (text: string, conversation = 'main') =>
    memory.log({ kind: 'message', speaker: 'user', text, conversation });
  say('一つ目');
  memory.log({ kind: 'cleared', conversation: 'main' });
  say('二つ目');
  memory.log({ kind: 'message', speaker: 'assistant', text: 'はい', conversation: 'main' });
  say('別の会話', 'other');
  memory.log({ kind: 'cleared', conversation: 'other' });
  memory.log({ kind: 'tool', tool: 'read', args: {} });
  clock.now = new Date('2026-12-08T09:00:00');
  memory.log({ kind: 'cleared', conversation: 'main' });
  say('三つ目');
  memory.log({ kind: 'cleared', conversation: 'main' });
  say('なぜ？');
  const texts = (count: number) =>
    memory.recentConversations('main', count).map((lines) => lines.map((line) => `${line.speaker}:${line.text}`));
  expect(texts(3)).toEqual([['user:一つ目'], ['user:二つ目', 'assistant:はい'], ['user:三つ目']]);
  expect(texts(2)).toEqual([['user:二つ目', 'assistant:はい'], ['user:三つ目']]);
  expect(memory.recentConversations('other', 3).map((lines) => lines.map((line) => line.text))).toEqual([['別の会話']]);
  expect(memory.recentConversations('none', 3)).toEqual([]);
});

test('recentConversations keeps the end of a long conversation', () => {
  const { memory } = memoryAt('2026-12-07');
  for (let n = 1; n <= 30; n++) memory.log({ kind: 'message', speaker: 'user', text: `${n}`, conversation: 'main' });
  memory.log({ kind: 'message', speaker: 'user', text: 'x'.repeat(1_000), conversation: 'main' });
  memory.log({ kind: 'cleared', conversation: 'main' });
  const [lines] = memory.recentConversations('main', 3);
  expect(lines).toHaveLength(20);
  expect(lines?.[0]?.text).toBe('12');
  expect(lines?.at(-1)?.text).toHaveLength(600);
});

test('read counts a negative offset from the end', () => {
  const { memory } = memoryAt('2026-12-02');
  for (const text of ['一', '二', '三']) memory.log({ kind: 'message', speaker: 'user', text });
  expect(memory.read('log/2026-12-02.jsonl', -2)).toMatch(/^2\t.*"text":"二".*\n3\t.*"text":"三"/);
  expect(memory.read('log/2026-12-02.jsonl', -9).split('\n')).toHaveLength(3);
});

test('read numbers lines and stays inside the memory', () => {
  const { memory } = memoryAt('2026-12-02');
  const at = memory.log({ kind: 'message', speaker: 'user', text: 'トマトに水' });
  expect(at).toBe('log/2026-12-02.jsonl#L1');
  expect(memory.read('log/2026-12-02.jsonl')).toMatch(/^1\t\{"at":.*"text":"トマトに水"\}$/);
  expect(memory.read('MEMORY.md', 1, 1)).toBe('1\t# MEMORY');
  expect(() => memory.read('USER.md')).toThrow('no such file');
  expect(() => memory.read('NOTES.md')).toThrow('no such file');
  expect(() => memory.read('../etc/passwd')).toThrow('no such file');
  expect(() => memory.read('.git/config')).toThrow('no such file');
});

test('a night grades used facts Good, overwrites corrected ones as Again and adds new facts', () => {
  const { memory, dir } = memoryAt('2026-12-02', true);
  memory.write('facts/cat.md', fact('cat.md', '猫の名前はモチ', 4, '2026-11-28'));
  memory.write('facts/car.md', fact('car.md', '車は白', 4, '2026-11-28'));
  memory.write('facts/idle.md', fact('idle.md', '昔の話', 4, '2026-11-28'));
  const result = applyNight(memory, {
    used: ['cat.md'],
    overwrite: [{ name: 'car.md', text: '車は青に変えた', source: ['log/2026-12-02.jsonl#L3'] }],
    add: [
      { text: '12/05 は歯医者', kind: 'episodic', source: ['log/2026-12-02.jsonl#L5'], keep: true },
      { text: 'トマトに毎朝水をやる', kind: 'procedural', source: ['log/2026-12-02.jsonl#L7'] },
    ],
    memory: '# MEMORY\n\n- 歯医者は 12/05\n',
  });
  expect(result).toEqual({ graded: 2, overwritten: 1, added: ['2026-12-02-001.md', '2026-12-02-002.md'] });

  const byName = new Map(memory.facts().map((f) => [f.name, f]));
  expect(byName.get('cat.md')?.s).toBeGreaterThan(4);
  expect(byName.get('car.md')).toMatchObject({ text: '車は青に変えた', lastUsed: '2026-12-02' });
  expect(byName.get('car.md')?.s).toBeLessThan(4);
  expect(byName.get('car.md')?.source).toEqual(['log/2026-11-01.jsonl#L1', 'log/2026-12-02.jsonl#L3']);
  expect(byName.get('idle.md')).toMatchObject({ s: 4, lastUsed: '2026-11-28' });
  expect(byName.get('car.md')?.kind).toBe('semantic');
  expect(byName.get('2026-12-02-001.md')?.kind).toBe('episodic');
  expect(byName.get('2026-12-02-002.md')?.kind).toBe('procedural');
  expect(byName.get('2026-12-02-001.md')?.s).toBeGreaterThan(byName.get('2026-12-02-002.md')?.s ?? 0);
  expect(readFileSync(join(dir, 'MEMORY.md'), 'utf8')).toBe('# MEMORY\n\n- 歯医者は 12/05\n');
});

test('a bad plan changes nothing', () => {
  const { memory } = memoryAt('2026-12-02');
  memory.write('facts/cat.md', fact('cat.md', '猫の名前はモチ', 4, '2026-11-28'));
  expect(() => applyNight(memory, { used: ['cat.md', 'missing.md'] })).toThrow('no such fact');
  expect(() => applyNight(memory, { memory: 'あ'.repeat(8_001) })).toThrow('at most 8000');
  const add = { text: 'x', kind: 'semantic' as const, source: ['log/2026-12-02.jsonl#L1'] };
  expect(() =>
    applyNight(memory, {
      add: [
        { ...add, name: 'a.md' },
        { ...add, name: 'a.md' },
      ],
    }),
  ).toThrow('a.md');
  expect(() => applyNight(memory, { add: [add, { ...add, source: ['a, b'] }] })).toThrow('not a source');
  expect(() => applyNight(memory, { add: [add, { ...add, kind: 'self' as 'semantic' }] })).toThrow('not a kind');
  expect(() =>
    applyNight(memory, { overwrite: [{ name: 'cat.md', text: 'a', kind: 'person' as 'semantic' }] }),
  ).toThrow('not a kind');
  expect(() =>
    applyNight(memory, {
      overwrite: [
        { name: 'cat.md', text: 'a' },
        { name: 'cat.md', text: 'b' },
      ],
    }),
  ).toThrow('twice');
  expect(memory.facts().map((f) => f.name)).toEqual(['cat.md']);
  expect(memory.facts()[0]).toMatchObject({ s: 4, lastUsed: '2026-11-28' });
});

test('a plan and an edit count the limit the same way, without the final line break', () => {
  const { memory } = memoryAt('2026-12-02');
  expect(Plan.safeParse({ memory: 'あ'.repeat(8_000) }).success).toBe(true);
  expect(Plan.safeParse({ memory: `${'あ'.repeat(8_000)}\n` }).success).toBe(true);
  expect(Plan.safeParse({ memory: 'あ'.repeat(8_001) }).success).toBe(false);
  expect(Plan.safeParse({ user: 'x' }).success).toBe(false);
  applyNight(memory, { memory: 'あ'.repeat(8_000) });
  expect(noteLength(memory.note('MEMORY.md'))).toBe(8_000);
});

test('the plan takes only the three kinds, and no about tags', () => {
  const add = { text: 'x', source: ['log/2026-12-02.jsonl#L1'] };
  for (const kind of ['semantic', 'episodic', 'procedural']) {
    expect(Plan.safeParse({ add: [{ ...add, kind }] }).success).toBe(true);
  }
  expect(Plan.safeParse({ add: [{ ...add, kind: 'self' }] }).success).toBe(false);
  expect(Plan.safeParse({ add: [add] }).success).toBe(false);
  expect(Plan.safeParse({ add: [{ ...add, kind: 'semantic', about: ['owner'] }] }).success).toBe(false);
  expect(Plan.safeParse({ overwrite: [{ name: 'a.md', text: 'x', kind: 'person' }] }).success).toBe(false);
});
