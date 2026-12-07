import { describe, expect, it } from 'vitest';

import { fingerX, settle, shownOffset, Swipe, SWIPE_FLICK } from '../../app/swipe-away.ts';

describe('swiping a card under the notch away', () => {
  it('follows the fingers to the right whether or not scrolling is natural', () => {
    expect(fingerX(-12, true)).toBe(12);
    expect(fingerX(12, false)).toBe(12);
  });

  it('moves freely to the right and only a little to the left', () => {
    expect(shownOffset(120)).toBe(120);
    expect(shownOffset(-20)).toBe(-5);
    expect(shownOffset(-400)).toBe(-24);
  });

  it('goes away past a third of the card or on a quick flick, and comes back otherwise', () => {
    expect(settle(160, 440, 0)).toBe('away');
    expect(settle(100, 440, 0)).toBe('back');
    expect(settle(40, 440, SWIPE_FLICK)).toBe('away');
    expect(settle(10, 440, 5)).toBe('back');
    expect(settle(-20, 440, 5)).toBe('back');
  });

  it('waits for a clear direction and then sticks to it', () => {
    const swipe = new Swipe();
    expect(swipe.move(4, 1)).toBeNull();
    expect(swipe.move(6, 1)).toBe(10);
    expect(swipe.move(0, 30)).toBe(10);
    expect(swipe.end(440, 0)).toBe('back');
  });

  it('leaves an up or down scroll to the list', () => {
    const swipe = new Swipe();
    expect(swipe.move(2, 12)).toBeNull();
    expect(swipe.move(200, 0)).toBeNull();
    expect(swipe.horizontal).toBe(false);
    expect(swipe.end(440, 3)).toBeNull();
  });

  it('sends a long swipe away', () => {
    const swipe = new Swipe();
    swipe.move(30, 2);
    swipe.move(150, 4);
    expect(swipe.end(440, 0)).toBe('away');
  });
});
