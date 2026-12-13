import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { MAX_MARKS } from '../../src/ui/mark.ts';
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

it('puts a new frame to the right of the frame changed last, and keeps a moved frame where it was put', () => {
  const { spaces } = started();
  const one = spaces.add('room', { title: 'a', html: '<p>a</p>' });
  const two = spaces.add('room', { title: 'b', html: '<p>b</p>' });
  expect(two.box).toEqual({ x: 688, y: 0, w: 640, h: 240 });
  expect(spaces.place(one.id, { x: 2_000, y: 500, w: 320, h: 900 })?.box).toEqual({ x: 2_000, y: 500, w: 320, h: 900 });
  expect(spaces.get('room')?.title).toBe('b');
  spaces.change(one.id, { html: '<p>A</p>' });
  expect(spaces.frame(one.id)?.box).toEqual({ x: 2_000, y: 500, w: 320, h: 900 });
  expect(spaces.add('room', { title: 'c', html: '<p>c</p>' }).box).toEqual({ x: 2_368, y: 500, w: 640, h: 240 });
  expect(spaces.place('f-00000000', { x: 0, y: 0, w: 320, h: 240 })).toBeNull();
});

it('places the frames kept before frames had a place one after another', () => {
  const { path } = started();
  const store = new Store(path);
  store.keepFrame('f-00000001', 'old', { title: 'a', html: '<p>a</p>' }, '2026-12-12T00:00:00.000Z');
  store.keepFrame('f-00000002', 'old', { title: 'b', html: '<p>b</p>' }, '2026-12-12T00:01:00.000Z');
  store.keepSpace('old', '2026-12-12T00:01:00.000Z');
  expect(new Spaces(store).get('old')?.frames.map((frame) => frame.box)).toEqual([
    { x: 0, y: 0, w: 640, h: 240 },
    { x: 688, y: 0, w: 640, h: 240 },
  ]);
  const spaces = new Spaces(store);
  expect(spaces.frame('f-00000002')?.box).toEqual({ x: 688, y: 0, w: 640, h: 240 });
  expect(spaces.change('f-00000002', { html: '<p>c</p>' })?.box).toEqual({ x: 688, y: 0, w: 640, h: 240 });
  expect(spaces.get('old')?.frames.find((frame) => frame.id === 'f-00000002')?.box).toEqual({
    x: 688,
    y: 0,
    w: 640,
    h: 240,
  });
});

it('keeps an old frame where it was when the one before it moves or goes', () => {
  const { path } = started();
  const store = new Store(path);
  for (const [id, at] of [
    ['f-00000001', '00'],
    ['f-00000002', '01'],
    ['f-00000003', '02'],
  ] as const) {
    store.keepFrame(id, 'old', { title: id, html: '<p>x</p>' }, `2026-12-12T00:${at}:00.000Z`);
  }
  store.keepSpace('old', '2026-12-12T00:02:00.000Z');
  const spaces = new Spaces(store);
  spaces.place('f-00000001', { x: 2_000, y: 0, w: 640, h: 240 });
  expect(spaces.frame('f-00000002')?.box).toEqual({ x: 688, y: 0, w: 640, h: 240 });
  spaces.remove('f-00000002');
  expect(spaces.frame('f-00000003')?.box).toEqual({ x: 1_376, y: 0, w: 640, h: 240 });
});

it('keeps the marks drawn in a space until it is deleted, new until Jarvis reads them', () => {
  const { spaces } = started();
  spaces.add('weather', { title: '天気', html: '<p>晴</p>' });
  spaces.add('budget', { title: '家賃', html: '<p>家賃</p>' });
  const circle = { kind: 'ellipse' as const, x: 1, y: 2, w: 3, h: 4 };
  expect(spaces.keepMark('weather', 'm1', circle)).toBe('kept');
  expect(spaces.keepMark('weather', 'm1', circle)).toBe('unchanged');
  expect(spaces.keepMark('budget', 'm1', circle)).toBe('elsewhere');
  expect(spaces.keepMark('nothing', 'm2', circle)).toBe('no-space');
  expect(spaces.marks('weather')).toEqual([{ id: 'm1', ...circle, unread: true }]);
  expect(spaces.unreadMarks('weather')).toBe(1);
  spaces.readMarks('weather', ['m1']);
  expect(spaces.marks('weather')[0]?.unread).toBe(false);
  expect(spaces.unreadMarks('weather')).toBe(0);
  expect(spaces.keepMark('weather', 'm1', circle)).toBe('unchanged');
  expect(spaces.marks('weather')[0]?.unread).toBe(false);
  expect(spaces.keepMark('weather', 'm1', { ...circle, w: 30 })).toBe('kept');
  expect(spaces.marks('weather')[0]?.unread).toBe(true);
  expect(spaces.removeMark('budget', 'm1')).toBe(false);
  expect(spaces.removeMark('weather', 'gone')).toBe(true);
  spaces.delete('weather');
  spaces.add('weather', { title: '天気', html: '<p>晴</p>' });
  expect(spaces.marks('weather')).toEqual([]);
});

it('keeps at most MAX_MARKS marks in a space', () => {
  const { spaces } = started();
  spaces.add('weather', { title: '天気', html: '<p>晴</p>' });
  const dot = { kind: 'rect' as const, x: 0, y: 0, w: 1, h: 1 };
  for (let index = 0; index < MAX_MARKS; index += 1) spaces.keepMark('weather', `m${index}`, dot);
  expect(spaces.keepMark('weather', 'one-more', dot)).toBe('full');
  expect(spaces.keepMark('weather', 'm0', { ...dot, w: 2 })).toBe('kept');
});
