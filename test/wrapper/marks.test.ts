import { describe, expect, it } from 'vitest';

import { MAX_SHOWN_MARKS, shownMarks, spotsOf } from '../../wrapper/marks.ts';

const frames = [
  { id: 'f-00000001', box: { x: 0, y: 0, w: 100, h: 100 } },
  { id: 'f-00000002', box: { x: 50, y: 0, w: 100, h: 100 } },
];

describe('where a mark falls', () => {
  it('gives each frame a shape covers, with the share of the frame it covers', () => {
    expect(spotsOf({ id: 'a', kind: 'rect', x: 40, y: 10, w: 20, h: 200 }, frames)).toEqual({
      on: [
        { frame: 'f-00000001', box: { x: 0.4, y: 0.1, w: 0.2, h: 0.9 } },
        { frame: 'f-00000002', box: { x: 0, y: 0.1, w: 0.1, h: 0.9 } },
      ],
    });
    expect(
      spotsOf(
        {
          id: 'b',
          kind: 'pen',
          x: 500,
          y: 500,
          w: 10,
          h: 10,
          points: [
            [500, 500],
            [510, 510],
          ],
        },
        frames,
      ),
    ).toEqual({
      on: [],
    });
  });

  it('gives an arrow the frame on top at each end', () => {
    const arrow = {
      id: 'c',
      kind: 'arrow' as const,
      x: 60,
      y: 50,
      w: 400,
      h: 0,
      points: [
        [60, 50],
        [460, 50],
      ] as [number, number][],
    };
    expect(spotsOf(arrow, frames)).toEqual({
      on: [],
      from: { frame: 'f-00000002', box: { x: 0.1, y: 0.5, w: 0, h: 0 } },
    });
  });
});

describe('the marks Jarvis reads', () => {
  it('puts new marks first and says how many it left out', async () => {
    const marks = Array.from({ length: MAX_SHOWN_MARKS + 2 }, (_, index) => ({
      id: `m${index}`,
      kind: 'rect' as const,
      x: 10,
      y: 10,
      w: 10,
      h: 10,
      unread: index === MAX_SHOWN_MARKS + 1,
    }));
    const shown = await shownMarks(marks, frames, async () => 'The settings stop reading frames.');
    expect(shown.more).toBe(2);
    expect(shown.marks[0]).toMatchObject({
      new: true,
      on: [{ frame: 'f-00000001', parts: 'The settings stop reading frames.' }],
    });
    expect(shown.marks[1]?.new).toBe(false);
    expect(shown.read).toEqual([`m${MAX_SHOWN_MARKS + 1}`]);
  });

  it('keeps the newest of too many new marks and leaves the rest unread', async () => {
    const marks = Array.from({ length: MAX_SHOWN_MARKS + 10 }, (_, index) => ({
      id: `m${index}`,
      kind: 'text' as const,
      x: 10,
      y: 10,
      w: 10,
      h: 10,
      text: `${index}`,
      unread: true,
    }));
    const shown = await shownMarks(marks, frames, async () => 'The settings stop reading frames.');
    expect(shown.marks[0]?.text).toBe(`${MAX_SHOWN_MARKS + 9}`);
    expect(shown.marks.at(-1)?.text).toBe('10');
    expect(shown.read).toHaveLength(MAX_SHOWN_MARKS);
    expect(shown.read).not.toContain('m9');
    expect(shown.more).toBe(10);
  });

  it('asks each frame once for every box on it', async () => {
    const asked: [string, number][] = [];
    await shownMarks(
      [
        { id: 'a', kind: 'rect', x: 0, y: 0, w: 10, h: 10, unread: true },
        { id: 'b', kind: 'text', x: 20, y: 20, w: 10, h: 10, text: 'x', unread: true },
      ],
      frames,
      async (frame, boxes) => {
        asked.push([frame, boxes.length]);
        return boxes.map(() => []);
      },
    );
    expect(asked).toEqual([['f-00000001', 2]]);
  });
});
