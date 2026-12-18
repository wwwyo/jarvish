import { describe, expect, it } from 'vitest';

import { lookedAt, MAX_SNAPSHOT_TEXT, meant } from '../control/snapshot.ts';

const window = (id: number, z: number, more: object = {}) => ({
  window_id: id,
  pid: 100 + id,
  app_name: `App ${id}`,
  title: null,
  bounds: { x: 0, y: 0, width: 500, height: 500 },
  layer: 0,
  z_index: z,
  is_on_screen: true,
  on_current_space: true,
  ...more,
});

describe('the window the user meant', () => {
  it('skips windows off screen, on another desktop, the screen-sharing marker and empty ones', () => {
    const windows = [
      window(1, 9, { is_on_screen: false }),
      window(2, 8, { on_current_space: false }),
      window(3, 7, { kind: 'window_sharing_indicator' }),
      window(4, 6, { bounds: { x: 0, y: 0, width: 0, height: 0 } }),
      window(5, 5),
    ];
    expect(meant(windows, { x: 10, y: 10 }, [])?.window.window_id).toBe(5);
  });

  it('takes the front window and keeps the pointer, wherever the pointer is', () => {
    const behind = window(1, 1, { bounds: { x: 600, y: 0, width: 500, height: 500 } });
    expect(meant([behind, window(2, 2)], { x: 700, y: 10 }, [])).toMatchObject({
      window: { window_id: 2 },
      pointer: { x: 700, y: 10 },
    });
  });

  it("takes the front app's titled window over an untitled one above it", () => {
    const button = window(1, 3, { pid: 7, bounds: { x: 100, y: 100, width: 106, height: 96 } });
    const document = window(2, 2, { pid: 7, title: 'Untitled' });
    const other = window(3, 1, { title: 'Elsewhere' });
    expect(meant([other, document, button], { x: 10, y: 10 }, [])?.window.window_id).toBe(2);
  });

  it("skips Navie's own windows in front", () => {
    expect(meant([window(1, 1), window(2, 2, { pid: 99 })], { x: 10, y: 10 }, [99])?.window.window_id).toBe(1);
  });

  it('finds nothing when only Navie is on screen', () => {
    expect(meant([window(1, 1, { app_name: 'Navie' })], { x: 10, y: 10 }, [])).toBeNull();
  });
});

describe('what a held window gives the model', () => {
  it('stops before the text runs past its limit and says it was cut', () => {
    const row = { role: 'AXStaticText', text: 'x'.repeat(900), frame: null };
    const read = lookedAt({
      app: 'Notes',
      window: null,
      pointer: null,
      selected: null,
      rows: Array(20).fill(row),
      image: null,
      partial: false,
    });
    expect(read.around.length).toBe(Math.floor(MAX_SNAPSHOT_TEXT / 900));
    expect(read.cut).toBe(true);
  });

  it('puts the selected text first and counts it toward the limit', () => {
    const row = { role: 'AXStaticText', text: 'x'.repeat(900), frame: null };
    const selected = 's'.repeat(MAX_SNAPSHOT_TEXT - 900);
    const read = lookedAt({
      app: 'Notes',
      window: null,
      pointer: null,
      selected,
      rows: [row, row],
      image: null,
      partial: false,
    });
    expect(read.selected).toBe(selected);
    expect(read.around).toHaveLength(1);
    expect(read.cut).toBe(true);
    expect(
      lookedAt({ app: 'Notes', window: null, pointer: null, selected: null, rows: [], image: null, partial: false }),
    ).not.toHaveProperty('selected');
  });

  it('counts the text under the pointer toward the limit too', () => {
    const at = { role: 'AXStaticText', text: 'x'.repeat(900), frame: { x: 0, y: 0, w: 10, h: 10 } };
    const selected = 's'.repeat(MAX_SNAPSHOT_TEXT - 900);
    const read = lookedAt({
      app: 'Notes',
      window: null,
      pointer: { x: 5, y: 5 },
      selected,
      rows: [at],
      image: null,
      partial: false,
    });
    expect(read.under).toEqual([{ role: 'AXStaticText', text: at.text }]);
    expect(read.around).toEqual([]);
    expect(read.cut).toBe(true);
  });
});
