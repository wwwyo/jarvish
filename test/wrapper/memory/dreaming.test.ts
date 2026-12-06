import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, test } from 'vitest';

import { abortDream, applyDream, beginDream, daysToDream, dreamStatus } from '../../../wrapper/memory/dream.ts';
import { parseFact } from '../../../wrapper/memory/fact.ts';
import { Memory } from '../../../wrapper/memory/memory.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'memory-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function memoryWithLog(today: string, days: Record<string, string[]>, git = false) {
  const dir = tempDir();
  const clock = { now: new Date(`${today}T12:00:00`) };
  const memory = new Memory(dir, { now: () => clock.now, git });
  for (const [day, texts] of Object.entries(days)) {
    clock.now = new Date(`${day}T09:00:00`);
    for (const text of texts) memory.log({ kind: 'message', speaker: 'user', text });
  }
  const at = (time: string) => {
    clock.now = new Date(time);
  };
  at(`${today}T03:00:00`);
  return { dir, memory, at };
}

test('dream: each past day once, oldest first, judged by the client; today waits', () => {
  const { dir, memory } = memoryWithLog('2026-12-03', {
    '2026-12-01': ['I water the tomatoes every morning'],
    '2026-12-02': ['actually I water them in the evening now', 'remember: my sister is Aya'],
    '2026-12-03': ['still today'],
  });
  expect(dreamStatus(memory)).toMatchObject({
    last_dream: null,
    days_waiting: ['2026-12-01', '2026-12-02'],
    running: false,
  });

  const first = beginDream(memory);
  expect(first.day).toBe('2026-12-01');
  expect(first.instructions).toContain('one JSON object');
  expect(first.material).toContain('log/2026-12-01.jsonl#L1\t');
  expect(first.material).toContain('user: I water the tomatoes every morning');
  expect(first.material).not.toContain('still today');
  expect(dreamStatus(memory).running).toBe(true);
  expect(() => beginDream(memory)).toThrow('another dream is running');

  const done = applyDream(memory, first.token, {
    add: [
      { text: 'The owner waters the tomatoes every morning.', kind: 'procedural', source: ['log/2026-12-01.jsonl#L1'] },
    ],
  });
  expect(done).toMatchObject({ day: '2026-12-01', added: ['2026-12-01-001.md'], days_waiting: ['2026-12-02'] });
  expect(existsSync(join(dir, '.night'))).toBe(false);
  expect(() => applyDream(memory, first.token, {})).toThrow('not running');

  const second = beginDream(memory);
  expect(second.day).toBe('2026-12-02');
  expect(second.material).toContain('The owner waters the tomatoes every morning.');
  applyDream(memory, second.token, {
    overwrite: [
      {
        name: '2026-12-01-001.md',
        text: 'The owner waters the tomatoes in the evening.',
        source: ['log/2026-12-02.jsonl#L1'],
      },
    ],
    add: [{ text: "The owner's sister is Aya.", kind: 'semantic', source: ['log/2026-12-02.jsonl#L2'], keep: true }],
    memory: '# MEMORY\n\nSister: Aya.',
  });

  const tomatoes = parseFact('2026-12-01-001.md', readFileSync(join(dir, 'facts/2026-12-01-001.md'), 'utf8'));
  expect(tomatoes).toMatchObject({
    date: '2026-12-01',
    lastUsed: '2026-12-02',
    text: 'The owner waters the tomatoes in the evening.',
    source: ['log/2026-12-01.jsonl#L1', 'log/2026-12-02.jsonl#L1'],
  });
  expect(readFileSync(join(dir, 'MEMORY.md'), 'utf8')).toBe('# MEMORY\n\nSister: Aya.\n');
  expect(dreamStatus(memory)).toMatchObject({ days_waiting: [], running: false });
  expect(() => beginDream(memory)).toThrow('nothing to dream');
});

test('dream: a refused plan changes nothing and the dream stays held until the client fixes it or gives up', () => {
  const { dir, memory } = memoryWithLog('2026-12-03', { '2026-12-02': ['hello'] });
  const { token } = beginDream(memory);
  for (const plan of [
    { add: [{ text: 'made up', kind: 'semantic' as const, source: ['log/2026-12-02.jsonl#L9'] }] },
    { add: [{ text: 'made up', kind: 'semantic' as const, source: ['log/2026-12-01.jsonl#L1'] }] },
    { add: [{ text: 'hello', kind: 'self' as 'semantic', source: ['log/2026-12-02.jsonl#L1'] }] },
    { used: ['no-such-fact.md'] },
  ]) {
    expect(() => applyDream(memory, token, plan)).toThrow();
  }
  expect(readdirSync(join(dir, 'facts'))).toEqual([]);
  expect(existsSync(join(dir, 'night.json'))).toBe(false);
  expect(dreamStatus(memory).running).toBe(true);

  expect(() => abortDream(memory, 'someone-else')).toThrow('not running');
  abortDream(memory, token);
  expect(dreamStatus(memory)).toMatchObject({ running: false, days_waiting: ['2026-12-02'] });
});

test('dream: a dead dream stops counting after an hour', () => {
  const { dir, memory } = memoryWithLog('2026-12-03', { '2026-12-02': ['hello'] });
  const dead = beginDream(memory);
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(join(dir, '.night'), old, old);
  expect(dreamStatus(memory).running).toBe(false);
  const next = beginDream(memory);
  expect(() => applyDream(memory, dead.token, {})).toThrow('not running');
  expect(applyDream(memory, next.token, {}).day).toBe('2026-12-02');
  expect(readdirSync(dir).filter((name) => name.startsWith('.night'))).toEqual([]);
});

test('dream status: when the last dream was, and which days wait', () => {
  const { memory, at } = memoryWithLog('2026-12-03', { '2026-12-01': ['hello'] });
  at('2026-12-02T09:30:00');
  expect(dreamStatus(memory)).toMatchObject({ last_dream: null, days_waiting: ['2026-12-01'] });
  applyDream(memory, beginDream(memory).token, {});
  expect(dreamStatus(memory)).toMatchObject({
    last_dream: new Date('2026-12-02T09:30:00').toISOString(),
    days_waiting: [],
  });
  expect(daysToDream(memory)).toEqual([]);
});

test('dream: the lock never goes into the memory history', () => {
  const { dir, memory } = memoryWithLog('2026-12-03', { '2026-12-01': ['a'], '2026-12-02': ['b'] }, true);
  const first = beginDream(memory);
  memory.edit('MEMORY.md', '', '- note');
  applyDream(memory, first.token, {});
  beginDream(memory);
  memory.commit('memory: anything');
  const tracked = execFileSync('git', ['ls-files'], { cwd: dir, encoding: 'utf8' });
  expect(tracked).toContain('night.json');
  expect(tracked).not.toContain('.night');
});

test('use: a search is not a use, a read is a weak one (Hard), a reply relying on it is a strong one (Good)', () => {
  const { dir, memory, at } = memoryWithLog('2026-12-03', {});
  for (const name of ['searched.md', 'read.md', 'relied.md']) {
    memory.writeFact({
      name,
      s: 5,
      d: 5,
      kind: 'semantic',
      date: '2026-11-01',
      source: [],
      lastUsed: '2026-11-01',
      text: name,
    });
  }
  at('2026-12-02T10:00:00');
  memory.log({
    kind: 'tool',
    tool: 'rg',
    args: ['x'],
    files: ['facts/searched.md', 'facts/read.md', 'facts/relied.md'],
  });
  memory.log({ kind: 'tool', tool: 'read', args: { path: './facts/read.md' }, files: ['./facts/read.md'] });
  memory.log({ kind: 'tool', tool: 'read', args: { path: 'facts/relied.md' }, files: ['facts/relied.md'] });
  memory.log({ kind: 'message', speaker: 'assistant', text: 'relied' });
  at('2026-12-03T03:00:00');

  expect(applyDream(memory, beginDream(memory).token, { used: ['relied.md'] }).graded).toBe(2);
  const fact = (name: string) => parseFact(name, readFileSync(join(dir, 'facts', name), 'utf8'));
  expect(fact('searched.md')).toMatchObject({ s: 5, lastUsed: '2026-11-01' });
  expect(fact('read.md').lastUsed).toBe('2026-12-02');
  expect(fact('relied.md').lastUsed).toBe('2026-12-02');
  expect(fact('read.md').s).toBeGreaterThan(5);
  expect(fact('relied.md').s).toBeGreaterThan(fact('read.md').s);
});

test('dream: a plan that fails while writing puts back what it wrote, and the same dream can apply it again', () => {
  const { dir, memory } = memoryWithLog('2026-12-03', { '2026-12-02': ['my sister is Aya'] });
  const { token } = beginDream(memory);
  const plan = {
    add: [{ text: "The owner's sister is Aya.", kind: 'semantic' as const, source: ['log/2026-12-02.jsonl#L1'] }],
    memory: '# MEMORY\n\nSister: Aya.',
  };
  const write = memory.write.bind(memory);
  let failures = 1;
  memory.write = (relative: string, content: string) => {
    if (relative === 'MEMORY.md' && failures-- > 0) throw new Error('disk full');
    write(relative, content);
  };
  expect(() => applyDream(memory, token, plan)).toThrow('disk full');
  expect(readdirSync(join(dir, 'facts'))).toEqual([]);
  expect(existsSync(join(dir, 'night.json'))).toBe(false);
  expect(dreamStatus(memory).running).toBe(true);

  expect(applyDream(memory, token, plan).added).toEqual(['2026-12-02-001.md']);
  expect(readdirSync(join(dir, 'facts'))).toEqual(['2026-12-02-001.md']);
  expect(readFileSync(join(dir, 'MEMORY.md'), 'utf8')).toBe('# MEMORY\n\nSister: Aya.\n');
});

test('dream: episodes fold into one semantic fact that cites their sources; the episodes stay', () => {
  const { dir, memory } = memoryWithLog('2026-12-04', {
    '2026-12-01': ['ran 5km this morning'],
    '2026-12-02': ['ran again before work'],
    '2026-12-03': ['I run every morning now'],
  });
  const episode = (token: string, day: string) =>
    applyDream(memory, token, {
      add: [{ text: `ran on ${day}`, kind: 'episodic', source: [`log/${day}.jsonl#L1`] }],
    });
  episode(beginDream(memory).token, '2026-12-01');
  episode(beginDream(memory).token, '2026-12-02');

  const third = beginDream(memory);
  expect(third.material).toContain('kind: episodic, date: 2026-12-01');
  expect(third.instructions).toContain('general knowledge');
  expect(third.instructions).toContain('fold');
  expect(() =>
    applyDream(memory, third.token, {
      add: [{ text: 'made up', kind: 'semantic', source: ['log/2026-11-30.jsonl#L1'] }],
    }),
  ).toThrow('not a line of 2026-12-03');
  expect(third.instructions).toContain('Do not overwrite the episodes themselves');
  applyDream(memory, third.token, {
    add: [
      {
        text: 'The owner runs every morning.',
        kind: 'semantic',
        source: ['log/2026-12-01.jsonl#L1', 'log/2026-12-02.jsonl#L1', 'log/2026-12-03.jsonl#L1'],
      },
    ],
  });
  const facts = readdirSync(join(dir, 'facts')).sort();
  expect(facts).toEqual(['2026-12-01-001.md', '2026-12-02-001.md', '2026-12-03-001.md']);
  expect(parseFact('x.md', readFileSync(join(dir, 'facts/2026-12-03-001.md'), 'utf8'))).toMatchObject({
    kind: 'semantic',
    source: ['log/2026-12-01.jsonl#L1', 'log/2026-12-02.jsonl#L1', 'log/2026-12-03.jsonl#L1'],
  });
});

test('dream: only episodes lend their sources; an overwrite may keep its own fact sources', () => {
  const { memory } = memoryWithLog('2026-12-03', {
    '2026-12-01': ['my sister is Aya'],
    '2026-12-02': ['Aya moved to Osaka'],
  });
  applyDream(memory, beginDream(memory).token, {
    add: [{ text: 'Sister: Aya.', kind: 'semantic', source: ['log/2026-12-01.jsonl#L1'] }],
  });
  const second = beginDream(memory);
  const name = memory.facts()[0]?.name ?? '';
  expect(() =>
    applyDream(memory, second.token, {
      add: [{ text: 'copied', kind: 'semantic', source: ['log/2026-12-01.jsonl#L1'] }],
    }),
  ).toThrow('not a line of 2026-12-02 or a source of an episode');
  applyDream(memory, second.token, {
    overwrite: [
      {
        name,
        text: 'Sister: Aya, who lives in Osaka.',
        source: ['log/2026-12-01.jsonl#L1', 'log/2026-12-02.jsonl#L1'],
      },
    ],
  });
  expect(memory.facts()[0]?.source).toEqual(['log/2026-12-01.jsonl#L1', 'log/2026-12-02.jsonl#L1']);
});

test('import: documents of a file or folder are dreamed one at a time into dateless facts that cite them, and not kept', () => {
  const { dir, memory } = memoryWithLog('2026-12-03', { '2026-12-02': ['I drink coffee black'] });
  const pages = join(dir, '..', 'pages');
  mkdirSync(join(pages, 'life', '.hidden'), { recursive: true });
  const page = '# Me\n\nI prefer short answers.\nI drink coffee with milk.\n';
  writeFileSync(join(pages, 'life', 'me.md'), page);
  writeFileSync(join(pages, 'life', 'empty.md'), ' \n');
  writeFileSync(join(pages, 'life', 'secret.local.md'), 'Kept out by Git.\n');
  writeFileSync(join(pages, 'life', 'photo.png'), 'not a page');
  writeFileSync(join(pages, 'life', '.hidden', 'x.md'), 'Hidden.\n');
  writeFileSync(join(pages, 'tea.txt'), 'I like tea.\n');
  writeFileSync(join(pages, '.gitignore'), '*.local.*\n');
  spawnSync('git', ['init', '-q'], { cwd: pages });
  const source = { origin: 'notes', from: pages };
  expect(dreamStatus(memory, [source]).documents_waiting).toEqual(['notes/life/me.md', 'notes/tea.txt']);
  expect(dreamStatus(memory, [{ origin: 'notes', from: join(pages, 'tea.txt') }]).documents_waiting).toEqual([
    'notes/tea.txt',
  ]);
  expect(dreamStatus(memory).documents_waiting).toEqual([]);
  expect(() => dreamStatus(memory, [{ origin: 'notes', from: join(pages, 'none') }])).toThrow('no such file');

  const day = beginDream(memory);
  expect(day.day).toBe('2026-12-02');
  applyDream(memory, day.token, {
    add: [{ text: 'The owner drinks coffee black.', kind: 'semantic', source: ['log/2026-12-02.jsonl#L1'] }],
  });

  const doc = beginDream(memory, [source]);
  expect(doc).toMatchObject({ import: 'notes/life/me.md' });
  expect(doc.day).toBeUndefined();
  expect(doc.instructions).toContain('Keep first what tells who the user is');
  expect(doc.material).toContain('I prefer short answers.');
  expect(doc.material).toContain('kind: semantic, date: 2026-12-02\nThe owner drinks coffee black.');
  const cites = ['import:notes/life/me.md'];
  for (const plan of [
    { add: [{ text: 'x', kind: 'semantic' as const, source: ['log/2026-12-02.jsonl#L1'] }] },
    { add: [{ text: 'x', kind: 'semantic' as const, source: ['import:notes/other.md'] }] },
    { add: [{ text: 'x', kind: 'episodic' as const, source: cites }] },
    { used: ['2026-12-02-001.md'] },
    { overwrite: [{ name: '2026-12-02-001.md', text: 'The owner drinks coffee with milk.', source: cites }] },
  ]) {
    expect(() => applyDream(memory, doc.token, plan)).toThrow();
  }
  const done = applyDream(memory, doc.token, {
    add: [
      { text: 'The owner prefers short answers.', kind: 'semantic', source: cites },
      { text: 'When answering the owner, lead with the answer.', kind: 'procedural', source: cites },
    ],
  });
  expect(done).toMatchObject({ import: 'notes/life/me.md', added: ['notes-001.md', 'notes-002.md'] });
  expect(existsSync(join(dir, 'import'))).toBe(false);
  expect(() => memory.read('import/notes/life/me.md')).toThrow('no such file');
  const head = readFileSync(join(dir, 'facts/notes-001.md'), 'utf8');
  expect(head).not.toContain('date:');
  expect(parseFact('notes-001.md', head)).toMatchObject({ date: '', source: cites, lastUsed: '2026-12-03' });
  expect(dreamStatus(memory, [source]).documents_waiting).toEqual(['notes/tea.txt']);
  applyDream(memory, beginDream(memory, [source]).token, {});
  expect(dreamStatus(memory, [source]).documents_waiting).toEqual([]);
  expect(() => beginDream(memory, [source])).toThrow('nothing to dream');
  expect(dreamStatus(memory).running).toBe(false);

  writeFileSync(join(pages, 'life', 'me.md'), `${page}I live in Tokyo.\n`);
  expect(dreamStatus(memory, [source]).documents_waiting).toEqual(['notes/life/me.md']);
  const again = beginDream(memory, [source]);
  expect(again.material).toContain('kind: semantic, imported\nThe owner prefers short answers.');
  const before = parseFact('notes-001.md', readFileSync(join(dir, 'facts/notes-001.md'), 'utf8'));
  applyDream(memory, again.token, {
    overwrite: [{ name: 'notes-001.md', text: 'The owner prefers short answers and lives in Tokyo.', source: cites }],
  });
  const after = parseFact('notes-001.md', readFileSync(join(dir, 'facts/notes-001.md'), 'utf8'));
  expect(after).toEqual({ ...before, text: 'The owner prefers short answers and lives in Tokyo.' });
  expect(dreamStatus(memory)).toMatchObject({ days_waiting: [] });
});

test('import: a day of conversation outweighs an imported fact', () => {
  const { memory, at } = memoryWithLog('2026-12-03', {});
  const file = join(memory.dir, '..', 'me.md');
  writeFileSync(file, 'I drink green tea.\n');
  const fresh = beginDream(memory, [{ origin: 'notes', from: file }]);
  applyDream(memory, fresh.token, {
    add: [{ text: 'The owner drinks green tea.', kind: 'semantic', source: ['import:notes/me.md'] }],
  });

  memory.log({ kind: 'message', speaker: 'user', text: 'I stopped drinking tea, only coffee now' });
  at('2026-12-04T09:00:00');
  const day = beginDream(memory);
  expect(day.instructions).toContain('What the user says in conversation outweighs it');
  expect(day.material).toContain('kind: semantic, imported\nThe owner drinks green tea.');
  applyDream(memory, day.token, {
    overwrite: [
      { name: 'notes-001.md', text: 'The owner drinks only coffee now.', source: ['log/2026-12-03.jsonl#L1'] },
    ],
  });
  const fact = memory.facts()[0];
  expect(fact).toMatchObject({ date: '2026-12-03', source: ['import:notes/me.md', 'log/2026-12-03.jsonl#L1'] });
});
