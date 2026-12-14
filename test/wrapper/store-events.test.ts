import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { expect, it } from 'vitest';

import type { JarvisEvent } from '../../wrapper/events.ts';
import { readStandingForms, STANDING_FORMS } from '../../wrapper/forms.ts';
import { Store } from '../../wrapper/store.ts';

it('writes all the events of a replay or none of them', () => {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'jarvis-events-')), 'jarvis.sqlite'));
  const first: JarvisEvent = { type: 'snippet', turnId: 't', text: 'a' };
  const broken = { type: 'snippet', turnId: 't', text: 1n } as unknown as JarvisEvent;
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
  expect(kept).toEqual([{ type: 'ui', turnId: 't', blocks: [], space: 'weather' }]);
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

it('drops the frames and space events kept while spaces lived in conversations, and keeps the turns', () => {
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
    { type: 'turn-start', turnId: 't2', text: 'pressed', frame: 'v' },
    { type: 'turn-add', turnId: 't2', text: 'again', frame: 'v' },
    { type: 'turn-start', turnId: 't3', text: 'hi' },
  ]);
});

it('keeps the secrets and the cards waiting for one that were kept while they were called variables', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'jarvis-events-')), 'jarvis.sqlite');
  new Store(path);
  const db = new DatabaseSync(path);
  db.exec('PRAGMA user_version = 4');
  db.prepare('INSERT INTO extensions (kind, name, data, updated_at) VALUES (?, ?, ?, ?)').run(
    'variable',
    'NOTION_TOKEN',
    JSON.stringify({ name: 'NOTION_TOKEN', setAt: 7 }),
    'now',
  );
  const waiting = [
    { actionId: 'a', conversationId: 'c', request: { kind: 'permission' }, after: { kind: 'variables' } },
  ];
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(STANDING_FORMS, JSON.stringify(waiting));
  db.close();
  const store = new Store(path);
  expect(store.extensions().secrets).toEqual([{ name: 'NOTION_TOKEN', setAt: 7 }]);
  expect(readStandingForms(store.setting(STANDING_FORMS)).map((form) => form.after)).toEqual([{ kind: 'secrets' }]);
});
