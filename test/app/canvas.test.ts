import { describe, expect, it } from 'vitest';

import {
  drawingToolOf,
  frameRect,
  framesTransform,
  readScene,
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
