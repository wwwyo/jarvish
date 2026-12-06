import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import type { JarvisEvent } from '../../wrapper/events.ts';
import { Store } from '../../wrapper/store.ts';

it('writes all the events of a replay or none of them', () => {
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'jarvis-events-')), 'jarvis.sqlite'));
  const first: JarvisEvent = { type: 'window-closed', window: 'a' };
  const broken = { type: 'window-closed', window: 1n } as unknown as JarvisEvent;
  expect(() => store.appendAll('c', [first, broken])).toThrow();
  expect(store.events('c', 0)).toEqual([]);
  expect(store.appendAll('c', [first, first]).map((event) => event.seq)).toEqual([1, 2]);
  expect(store.events('c', 0)).toHaveLength(2);
});
