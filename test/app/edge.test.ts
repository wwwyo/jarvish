import { describe, expect, it } from 'vitest';

import { type Laid, untransformedBox } from '../../app/edge.ts';

const laid = (left: number, top: number, width: number, height: number, parent: Laid | null = null): Laid => ({
  offsetLeft: left,
  offsetTop: top,
  offsetWidth: width,
  offsetHeight: height,
  offsetParent: parent,
});

describe('the parts the edge draws', () => {
  it('places a part by its layout in the window, adding up its offset parents', () => {
    const page = laid(0, 0, 768, 722);
    const frame = laid(368, 1, 400, 720, page);
    expect(untransformedBox(frame)).toEqual({ x: 368, y: 1, width: 400, height: 720 });
    const row = laid(12, 40, 376, 48, frame);
    expect(untransformedBox(row)).toEqual({ x: 380, y: 41, width: 376, height: 48 });
  });

  it('stops at a parent that is not laid out', () => {
    const card = { ...laid(1, 241, 360, 240), offsetParent: {} };
    expect(untransformedBox(card)).toEqual({ x: 1, y: 241, width: 360, height: 240 });
  });
});
