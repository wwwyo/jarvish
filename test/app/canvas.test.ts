import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  drawingToolOf,
  frameAtPoint,
  frameRect,
  framesTransform,
  Placements,
  readScene,
  RETRY_AFTER_MS,
  SAVE_AFTER_MS,
  type SceneElement,
  START_VIEW,
  wheeled,
} from '../../app/canvas.ts';

const element = (id: string, over: Partial<SceneElement> = {}): SceneElement => ({
  id,
  x: 10,
  y: 20,
  width: 400,
  height: 300,
  angle: 0,
  isDeleted: false,
  customData: { frame: id },
  ...over,
});

describe('the canvas of a space', () => {
  it('draws each frame as an invisible rectangle that is grabbed anywhere inside', () => {
    expect(frameRect('f-00000001', { x: 1, y: 2, w: 640, h: 240 })).toMatchObject({
      type: 'rectangle',
      id: 'f-00000001',
      x: 1,
      y: 2,
      width: 640,
      height: 240,
      opacity: 0,
      fillStyle: 'solid',
      customData: { frame: 'f-00000001' },
    });
  });

  it('reads where each frame is, which ones the owner deleted, and anything else drawn', () => {
    const known = new Set(['f-00000001', 'f-00000002']);
    const read = readScene([element('f-00000001', { width: 50 }), element('f-00000002', { isDeleted: true })], known);
    expect([...read.places]).toEqual([['f-00000001', { x: 10, y: 20, w: 160 }]]);
    expect(read.removed).toEqual(['f-00000002']);
    expect(read.stray).toBe(true);
    expect(readScene([element('f-00000001', { width: 50 })], known, new Map(), true).stray).toBe(false);
    expect(readScene([element('f-00000001')], known).stray).toBe(false);
    expect(readScene([element('drawn', { customData: undefined })], known).stray).toBe(true);
    expect(readScene([element('f-00000001', { angle: 1 })], known).stray).toBe(true);
    expect(readScene([element('copy', { customData: { frame: 'f-00000001' } })], known).stray).toBe(true);
    expect(readScene([element('gone', { isDeleted: true })], known)).toMatchObject({ removed: [], stray: false });
    const tall = new Map([['f-00000001', 500]]);
    expect(readScene([element('f-00000001')], known, tall).stray).toBe(true);
    expect(readScene([element('f-00000001', { height: 500 })], known, tall).stray).toBe(false);
    expect(readScene([element('f-00000001')], known, tall, true).stray).toBe(false);
    const far = readScene([element('f-00000001', { x: 1_000_001, y: -1_000_001 })], known);
    expect(far.places.get('f-00000001')).toMatchObject({ x: 1_000_000, y: -1_000_000 });
    expect(far.stray).toBe(true);
  });

  it('pans with the wheel and zooms around the pointer with the wheel and control', () => {
    expect(wheeled(START_VIEW, { deltaX: 30, deltaY: -40, ctrlKey: false, x: 0, y: 0 })).toEqual({
      scrollX: -30,
      scrollY: 40,
      zoom: 1,
    });
    const zoomed = wheeled(START_VIEW, { deltaX: 0, deltaY: -50, ctrlKey: true, x: 200, y: 100 });
    expect(zoomed.zoom).toBe(1.5);
    expect(200 / zoomed.zoom - zoomed.scrollX).toBeCloseTo(200);
    expect(100 / zoomed.zoom - zoomed.scrollY).toBeCloseTo(100);
    expect(wheeled(START_VIEW, { deltaX: 0, deltaY: 10_000, ctrlKey: true, x: 0, y: 0 }).zoom).toBe(0.1);
  });

  it('moves the frames behind with the view, and leaves the drawing layer inert while operating', () => {
    expect(framesTransform({ scrollX: -30, scrollY: 40, zoom: 2 })).toBe('scale(2) translate(-30px, 40px)');
    expect(drawingToolOf('operate')).toBe('hand');
    expect(drawingToolOf('selection')).toBe('selection');
  });
});

describe('placing frames', () => {
  const box = (x: number) => ({ x, y: 0, w: 640, h: 240 });

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('saves a move after a pause and keeps it over a refresh until the save lands', async () => {
    const sent: [string, number][] = [];
    const placements = new Placements(async (id, at) => {
      sent.push([id, at.x]);
    });
    placements.stored([
      { id: 'a', box: box(0) },
      { id: 'b', box: box(700) },
    ]);
    placements.put('b', box(900));
    expect(
      placements
        .stored([
          { id: 'a', box: box(10) },
          { id: 'b', box: box(700) },
        ])
        .get('b'),
    ).toEqual(box(900));
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    expect(sent).toEqual([['b', 900]]);
    placements.put('a', box(30));
    placements.settle();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([
      ['b', 900],
      ['a', 30],
    ]);
    expect(placements.stored([{ id: 'b', box: box(700) }]).get('b')).toEqual(box(700));
  });

  it('tries a failed save again and saves what is waiting when closed', async () => {
    let fail = true;
    const sent: number[] = [];
    const placements = new Placements(async (_id, at) => {
      sent.push(at.x);
      if (fail) throw new Error('down');
    });
    placements.stored([{ id: 'a', box: box(0) }]);
    placements.put('a', box(50));
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    fail = false;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS);
    expect(sent).toEqual([50, 50]);
    placements.put('a', box(80));
    placements.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([50, 50, 80]);
  });

  it('sends one save of a frame at a time, so a move back is saved after the move', async () => {
    const sent: number[] = [];
    const landed: (() => void)[] = [];
    const placements = new Placements(
      (_id, at) =>
        new Promise((done) => {
          sent.push(at.x);
          landed.push(done);
        }),
    );
    placements.stored([{ id: 'a', box: box(0) }]);
    placements.put('a', box(900));
    placements.flush();
    placements.put('a', box(0));
    placements.flush();
    expect(sent).toEqual([900]);
    landed.shift()?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([900, 0]);
  });
});

describe('frameAtPoint', () => {
  const shown = (frame: string, left: number, top: number, scale: number) => ({
    frame,
    left,
    top,
    width: 400 * scale,
    height: 200 * scale,
    innerWidth: 400,
    innerHeight: 200,
  });

  it("finds the frame on top under the point, in the frame's own pixels at any zoom", () => {
    const whole = { left: 0, top: 0, right: 1000, bottom: 1000 };
    const frames = [shown('f-aaaaaaaa', 0, 0, 1), shown('f-bbbbbbbb', 100, 50, 0.5)];
    expect(frameAtPoint(frames, 150, 100, whole)).toEqual({ frame: 'f-bbbbbbbb', x: 100, y: 100 });
    expect(frameAtPoint(frames, 20, 20, whole)).toEqual({ frame: 'f-aaaaaaaa', x: 20, y: 20 });
    expect(frameAtPoint(frames, 500, 20, whole)).toBeNull();
    expect(frameAtPoint([{ ...shown('f-cccccccc', 0, 0, 1), width: 0 }], 0, 0, whole)).toBeNull();
  });

  it('finds nothing where the canvas does not show, though a frame runs on behind it', () => {
    const frames = [shown('f-aaaaaaaa', 100, -64, 1)];
    const canvas = { left: 0, top: 36, right: 800, bottom: 600 };
    expect(frameAtPoint(frames, 150, 20, canvas)).toBeNull();
    expect(frameAtPoint(frames, 150, 40, canvas)).toEqual({ frame: 'f-aaaaaaaa', x: 50, y: 104 });
  });
});
