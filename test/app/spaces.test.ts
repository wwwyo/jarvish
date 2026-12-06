import { describe, expect, it } from 'vitest';

import { matching, spaceRows, tabHeight } from '../../app/spaces.ts';

describe('the list of spaces', () => {
  it('takes the spaces the wrapper lists, naming one without a title by its space name', () => {
    expect(
      spaceRows({
        spaces: [
          { space: 'weather', title: '東京の天気', kind: 'visual', open: true },
          { space: 'todo', title: null, kind: 'ui', open: false },
          { space: 'Bad Name', title: 'x', kind: 'ui', open: true },
          null,
        ],
      }),
    ).toEqual([
      { space: 'weather', title: '東京の天気', kind: 'visual', open: true },
      { space: 'todo', title: 'todo', kind: 'ui', open: false },
    ]);
    expect(spaceRows(null)).toEqual([]);
    expect(spaceRows({ spaces: 'no' })).toEqual([]);
    expect(spaceRows({ windows: [{ window: 'weather', title: 'x', kind: 'ui', open: true }] })).toEqual([]);
  });

  it('finds spaces by their title, whatever the case', () => {
    const rows = spaceRows({
      spaces: [
        { space: 'weather', title: '東京の天気', kind: 'visual', open: true },
        { space: 'servers', title: 'MCP servers', kind: 'ui', open: false },
      ],
    });
    expect(matching(rows, ' mcp ').map((row) => row.space)).toEqual(['servers']);
    expect(matching(rows, '天気').map((row) => row.space)).toEqual(['weather']);
    expect(matching(rows, '')).toEqual(rows);
  });

  it('grows the closed tab by one dot for each open space', () => {
    const row = { space: 'a', title: 'a', kind: 'ui' as const, open: true };
    expect(tabHeight([])).toBe(42);
    expect(tabHeight([{ ...row, open: false }])).toBe(42);
    expect(tabHeight([row, { ...row, space: 'b' }, { ...row, space: 'c' }])).toBe(86);
  });
});
