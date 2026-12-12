import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { type SpaceChange, Spaces } from '../../wrapper/spaces.ts';
import { Store } from '../../wrapper/store.ts';

function started() {
  const path = join(mkdtempSync(join(tmpdir(), 'jarvis-spaces-')), 'jarvis.sqlite');
  let minute = 0;
  const changes: SpaceChange[] = [];
  const now = () => new Date(Date.UTC(2026, 11, 12, 0, minute++));
  return { path, changes, spaces: new Spaces(new Store(path), (change) => changes.push(change), now), now };
}

it('keeps frames in their spaces, newest space first, titled by the frame changed last', () => {
  const { spaces, changes } = started();
  const weather = spaces.add('weather', { title: '天気', html: '<p>晴</p>', hosts: ['api.example.com'] });
  const budget = spaces.add('budget', { title: '家賃', html: '<p>家賃</p>' });
  expect(weather.id).toMatch(/^f-[0-9a-f]{8}$/);
  expect(spaces.list().map(({ name, title }) => [name, title])).toEqual([
    ['budget', '家賃'],
    ['weather', '天気'],
  ]);
  spaces.add('weather', { title: '降水', html: '<p>10%</p>' });
  spaces.change(weather.id, { html: '<p>雨</p>', title: '明日の天気' });
  expect(spaces.get('weather')).toMatchObject({
    title: '明日の天気',
    frames: [
      { id: weather.id, title: '明日の天気', html: '<p>雨</p>', hosts: ['api.example.com'] },
      { title: '降水', hosts: [] },
    ],
  });
  expect(spaces.list(1).map(({ name }) => name)).toEqual(['weather']);
  expect(spaces.frame(budget.id)).toMatchObject({ space: 'budget', title: '家賃' });
  expect(changes.slice(0, 2)).toEqual([
    { space: 'weather', frame: weather.id },
    { space: 'budget', frame: budget.id },
  ]);
});

it('keeps an emptied space until it is deleted, and deletes it with its frames', () => {
  const { spaces, changes, path } = started();
  const one = spaces.add('weather', { title: '天気', html: '<p>晴</p>' });
  expect(spaces.remove(one.id)?.id).toBe(one.id);
  expect(spaces.remove(one.id)).toBeNull();
  expect(spaces.get('weather')).toMatchObject({ title: null, frames: [] });
  const two = spaces.add('weather', { title: '雨', html: '<p>雨</p>' });
  expect(spaces.delete('weather')?.map((frame) => frame.id)).toEqual([two.id]);
  expect(spaces.delete('weather')).toBeNull();
  expect(spaces.has('weather')).toBe(false);
  expect(spaces.frame(two.id)).toBeNull();
  expect(changes.at(-1)).toEqual({ space: 'weather' });
  expect(new Spaces(new Store(path)).list()).toEqual([]);
});

it('reads the spaces back after a restart', () => {
  const { spaces, path } = started();
  const kept = spaces.add('todo', { title: 'a', html: '<p>a</p>' });
  expect(new Spaces(new Store(path)).frame(kept.id)).toEqual(kept);
  expect(spaces.change('f-00000000', { html: '<p>x</p>' })).toBeNull();
});
