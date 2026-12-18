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

  it('takes the window under the pointer over the front one', () => {
    const behind = window(1, 1, { title: 'Behind', bounds: { x: 600, y: 0, width: 500, height: 500 } });
    expect(meant([behind, window(2, 2, { title: 'Front' })], { x: 700, y: 10 }, [])).toMatchObject({
      window: { window_id: 1 },
      pointer: { x: 700, y: 10 },
    });
  });

  it('takes the front window and keeps the pointer when the pointer is on no window', () => {
    expect(meant([window(1, 1), window(2, 2)], { x: 700, y: 10 }, [])).toMatchObject({
      window: { window_id: 2 },
      pointer: { x: 700, y: 10 },
    });
  });

  const textEdit = (pointer: { x: number; y: number }, front: object = {}) => {
    const document = window(1, 3, {
      pid: 7,
      app_name: 'TextEdit',
      title: 'note.txt',
      bounds: { x: 141, y: 64, width: 673, height: 439 },
    });
    const writingTools = window(2, 4, {
      pid: 7,
      app_name: 'TextEdit',
      title: '',
      bounds: { x: 300, y: 110, width: 53, height: 48 },
    });
    const other = window(3, 5, { title: 'Elsewhere', bounds: { x: 900, y: 0, width: 500, height: 500 }, ...front });
    return meant([other, document, writingTools], pointer, [])?.window.window_id;
  };

  it('reads the document under the pointer, not the Writing Tools button window above it', () => {
    expect(textEdit({ x: 200, y: 128 })).toBe(1);
  });

  it('reads the document when the pointer is on the Writing Tools button window itself', () => {
    expect(textEdit({ x: 320, y: 130 })).toBe(1);
  });

  it("reads the front app's titled window, not its Writing Tools button window, when the pointer is on no window", () => {
    expect(textEdit({ x: 1430, y: 880 }, { z_index: 2 })).toBe(1);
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
