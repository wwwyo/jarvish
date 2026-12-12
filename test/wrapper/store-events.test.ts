import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { expect, it } from 'vitest';

import type { JarvisEvent } from '../../wrapper/events.ts';
import { Store } from '../../wrapper/store.ts';

it('writes all the events of a replay or none of them', () => {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'jarvis-events-')), 'jarvis.sqlite'));
  const first: JarvisEvent = { type: 'space-closed', space: 'a' };
  const broken = { type: 'space-closed', space: 1n } as unknown as JarvisEvent;
  expect(() => store.appendAll('c', [first, broken])).toThrow();
  expect(store.events('c', 0)).toEqual([]);
  expect(store.appendAll('c', [first, first]).map((event) => event.seq)).toEqual([1, 2]);
  expect(store.events('c', 0)).toHaveLength(2);
});

it('names the spaces of events kept before they were called spaces', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'jarvis-events-')), 'jarvis.sqlite');
  new Store(path);
  const db = new DatabaseSync(path);
  db.exec('PRAGMA user_version = 0');
  const add = db.prepare('INSERT INTO events (conversation_id, seq, at, data) VALUES (?, ?, ?, ?)');
  const old = [
    { type: 'ui', turnId: 't', blocks: [], window: 'weather' },
    { type: 'window-closed', window: 'weather' },
    { type: 'window-deleted', window: 'weather' },
    { type: 'moved', from: 'a', to: 'b' },
  ];
  old.forEach((event, index) => add.run('c', index + 1, 'now', JSON.stringify(event)));
  db.close();
  const kept = new Store(path).events('c', 0).map(({ seq: _seq, at: _at, ...event }) => event);
  expect(kept).toEqual([
    { type: 'ui', turnId: 't', blocks: [], space: 'weather' },
    { type: 'space-closed', space: 'weather' },
    { type: 'space-deleted', space: 'weather' },
    { type: 'moved', from: 'a', to: 'b' },
  ]);
});

it('names the actions of events kept while they were called asks', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'jarvis-events-')), 'jarvis.sqlite');
  new Store(path);
  const db = new DatabaseSync(path);
  db.exec('PRAGMA user_version = 1');
  const add = db.prepare('INSERT INTO events (conversation_id, seq, at, data) VALUES (?, ?, ?, ?)');
  const old = [
    { type: 'ask', turnId: 't', askId: 'a', spoken: 'Go?', kind: 'question', question: 'Go?', options: [] },
    { type: 'ask-retry', askId: 'a', heard: 'hm', message: 'again' },
    { type: 'ask-closed', askId: 'a', choice: null, by: 'timeout' },
  ];
  old.forEach((event, index) => add.run('c', index + 1, 'now', JSON.stringify(event)));
  db.close();
  const kept = new Store(path).events('c', 0).map(({ seq: _seq, at: _at, ...event }) => event);
  expect(kept).toEqual([
    { type: 'action', turnId: 't', actionId: 'a', spoken: 'Go?', kind: 'question', question: 'Go?', options: [] },
    { type: 'action-retry', actionId: 'a', heard: 'hm', message: 'again' },
    { type: 'action-closed', actionId: 'a', choice: null, by: 'timeout' },
  ]);
});

it('names the frames of events kept while they were called visuals', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'jarvis-events-')), 'jarvis.sqlite');
  new Store(path);
  const db = new DatabaseSync(path);
  db.exec('PRAGMA user_version = 2');
  const add = db.prepare('INSERT INTO events (conversation_id, seq, at, data) VALUES (?, ?, ?, ?)');
  const old = [
    { type: 'visual', turnId: 't', visualId: 'v', title: 'Weather', html: '<p>sun</p>', space: 'weather' },
    { type: 'turn-start', turnId: 't2', text: 'pressed', visual: 'v' },
    { type: 'turn-add', turnId: 't2', text: 'again', visual: 'v' },
    { type: 'turn-start', turnId: 't3', text: 'hi' },
    { type: 'visual-closed', visualId: 'v' },
  ];
  old.forEach((event, index) => add.run('c', index + 1, 'now', JSON.stringify(event)));
  db.close();
  const kept = new Store(path).events('c', 0).map(({ seq: _seq, at: _at, ...event }) => event);
  expect(kept).toEqual([
    { type: 'frame', turnId: 't', frameId: 'v', title: 'Weather', html: '<p>sun</p>', space: 'weather' },
    { type: 'turn-start', turnId: 't2', text: 'pressed', frame: 'v' },
    { type: 'turn-add', turnId: 't2', text: 'again', frame: 'v' },
    { type: 'turn-start', turnId: 't3', text: 'hi' },
    { type: 'frame-closed', frameId: 'v' },
  ]);
});
