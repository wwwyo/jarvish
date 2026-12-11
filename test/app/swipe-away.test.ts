import { describe, expect, it } from 'vitest';

import { fingerY, scrollTakes, settle, shownOffset, Swipe } from '../../app/swipe-away.ts';

describe('scrolling a card under the notch up and away', () => {
  it('follows the fingers up whether or not scrolling is natural', () => {
    expect(fingerY(12, true)).toBe(-12);
    expect(fingerY(-12, false)).toBe(-12);
  });

  it('moves freely up and only a little down', () => {
    expect(shownOffset(-120)).toBe(-120);
    expect(shownOffset(20)).toBe(5);
    expect(shownOffset(400)).toBe(24);
  });

  it('goes away past a third of the card and comes back otherwise', () => {
    expect(settle(-80, 200)).toBe('away');
    expect(settle(-50, 200)).toBe('back');
    expect(settle(40, 200)).toBe('back');
  });

  it('waits for a clear direction and then sticks to it', () => {
    const swipe = new Swipe();
    expect(swipe.move(1, -4)).toBeNull();
    expect(swipe.move(1, -6)).toBe(-10);
    expect(swipe.move(30, 0)).toBe(-10);
    expect(swipe.end(200)).toBe('back');
  });

  it('leaves a sideways scroll alone', () => {
    const swipe = new Swipe();
    expect(swipe.move(12, -2)).toBeNull();
    expect(swipe.move(0, -200)).toBeNull();
    expect(swipe.vertical).toBe(false);
    expect(swipe.end(200)).toBeNull();
  });

  it('sends a long scroll up away', () => {
    const swipe = new Swipe();
    swipe.move(2, -30);
    swipe.move(4, -150);
    expect(swipe.end(200)).toBe('away');
  });

  it('lets text that can still scroll that way scroll first', () => {
    const middle = { scrollTop: 40, scrollHeight: 400, clientHeight: 320 };
    const foot = { scrollTop: 80, scrollHeight: 400, clientHeight: 320 };
    const head = { scrollTop: 0, scrollHeight: 400, clientHeight: 320 };
    expect(scrollTakes([middle], true)).toBe(true);
    expect(scrollTakes([foot], true)).toBe(false);
    expect(scrollTakes([head], false)).toBe(false);
    expect(scrollTakes([foot], false)).toBe(true);
    expect(scrollTakes([], true)).toBe(false);
  });
});
