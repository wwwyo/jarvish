import { describe, expect, it } from 'vitest';

import { closedHeight, matching, railRows } from '../../app/rail.ts';

describe('the list of windows', () => {
  it('takes the windows the wrapper lists, naming one without a title by its window name', () => {
    expect(
      railRows({
        windows: [
          { window: 'weather', title: '東京の天気', kind: 'visual', open: true },
          { window: 'todo', title: null, kind: 'ui', open: false },
          { window: 'Bad Name', title: 'x', kind: 'ui', open: true },
          null,
        ],
      }),
    ).toEqual([
      { window: 'weather', title: '東京の天気', kind: 'visual', open: true },
      { window: 'todo', title: 'todo', kind: 'ui', open: false },
    ]);
    expect(railRows(null)).toEqual([]);
    expect(railRows({ windows: 'no' })).toEqual([]);
  });

  it('finds windows by their title, whatever the case', () => {
    const rows = railRows({
      windows: [
        { window: 'weather', title: '東京の天気', kind: 'visual', open: true },
        { window: 'servers', title: 'MCP servers', kind: 'ui', open: false },
      ],
    });
    expect(matching(rows, ' mcp ').map((row) => row.window)).toEqual(['servers']);
    expect(matching(rows, '天気').map((row) => row.window)).toEqual(['weather']);
    expect(matching(rows, '')).toEqual(rows);
  });

  it('grows the closed rail by one dot for each open window', () => {
    const row = { window: 'a', title: 'a', kind: 'ui' as const, open: true };
    expect(closedHeight([])).toBe(42);
    expect(closedHeight([{ ...row, open: false }])).toBe(42);
    expect(closedHeight([row, { ...row, window: 'b' }, { ...row, window: 'c' }])).toBe(86);
  });
});
