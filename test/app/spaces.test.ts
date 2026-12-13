import { describe, expect, it } from 'vitest';

import { tabHeight } from '../../app/edge.ts';
import { matching, shownSpace, spaceRows } from '../../app/spaces.ts';

describe('the list of spaces', () => {
  it('takes the spaces the wrapper lists, naming one without a title by its space name', () => {
    expect(
      spaceRows({
        spaces: [
          { name: 'weather', title: '東京の天気' },
          { name: 'todo', title: null },
          { name: 'Bad Name', title: 'x' },
          null,
        ],
      }),
    ).toEqual([
      { space: 'weather', title: '東京の天気' },
      { space: 'todo', title: 'todo' },
    ]);
    expect(spaceRows(null)).toEqual([]);
    expect(spaceRows({ spaces: 'no' })).toEqual([]);
    expect(spaceRows({ windows: [{ window: 'weather', title: 'x', open: true }] })).toEqual([]);
  });

  it('finds spaces by their title, whatever the case', () => {
    const rows = spaceRows({
      spaces: [
        { name: 'weather', title: '東京の天気' },
        { name: 'servers', title: 'MCP servers' },
      ],
    });
    expect(matching(rows, ' mcp ').map((row) => row.space)).toEqual(['servers']);
    expect(matching(rows, '天気').map((row) => row.space)).toEqual(['weather']);
    expect(matching(rows, '')).toEqual(rows);
  });

  it("reads a space's frames, the marks drawn in it and the calls waiting for them, leaving out what does not fit", () => {
    const call = { callId: 'k1', space: 'weather', frameId: 'f-0000000a', method: 'snapshot', input: {} };
    expect(
      shownSpace({
        name: 'weather',
        title: '天気',
        frames: [
          { id: 'f-0000000a', title: '天気', html: '<p>晴</p>', box: { x: 5, y: 6, w: 300, h: 200 } },
          { id: 'v-0000000b', title: '古い', html: '<p>x</p>' },
          { id: 'f-0000000c', title: 1, html: '<p>x</p>' },
          { id: 'f-0000000d', title: '雨', html: '<p>雨</p>', box: { x: 0, y: 0, w: 1 } },
        ],
        marks: [
          { id: 'm1', kind: 'rect', x: 1, y: 2, w: 3, h: 4 },
          { id: 'm2', kind: 'image', x: 1, y: 2, w: 3, h: 4 },
        ],
        calls: [call, { ...call, space: 'budget' }, { ...call, method: 'run' }],
      }),
    ).toEqual({
      space: 'weather',
      title: '天気',
      frames: [
        { id: 'f-0000000a', title: '天気', html: '<p>晴</p>', box: { x: 5, y: 6, w: 300, h: 200 } },
        { id: 'f-0000000d', title: '雨', html: '<p>雨</p>', box: { x: 353, y: 6, w: 640, h: 240 } },
      ],
      marks: [{ id: 'm1', kind: 'rect', x: 1, y: 2, w: 3, h: 4 }],
      calls: [{ type: 'frame-call', ...call }],
    });
    expect(shownSpace({ name: 'Bad Name', frames: [] })).toBeNull();
    expect(shownSpace(null)).toBeNull();
  });

  it('grows the closed tab by one dot for each dot it shows, from a tab of one', () => {
    expect(tabHeight(0)).toBe(31);
    expect(tabHeight(1)).toBe(31);
    expect(tabHeight(3)).toBe(63);
  });
});
