import { describe, expect, it } from 'vitest';

import { STACK_GAP, STACK_PEEK, stackLayout } from '../../app/card-stack.ts';

describe('the cards under the notch', () => {
  it('shows one card as it is', () => {
    expect(stackLayout([60], false)).toEqual({ height: 60, cards: [{ y: 0, scale: 1, height: null, shown: true }] });
  });

  it('stacks several behind the first, each peeking out a little and a little narrower', () => {
    const layout = stackLayout([60, 90, 40], false);
    expect(layout.height).toBe(60 + 2 * STACK_PEEK);
    expect(layout.cards.map((card) => card.y)).toEqual([0, STACK_PEEK, 2 * STACK_PEEK]);
    expect(layout.cards.map((card) => card.height)).toEqual([null, 60, 60]);
    expect(layout.cards[1]?.scale).toBeLessThan(1);
    expect(layout.cards[2]?.scale).toBeLessThan(layout.cards[1]?.scale ?? 1);
  });

  it('keeps the stack two deep and hides the rest behind', () => {
    const layout = stackLayout([60, 60, 60, 60, 60], false);
    expect(layout.height).toBe(60 + 2 * STACK_PEEK);
    expect(layout.cards.map((card) => card.shown)).toEqual([true, true, true, false, false]);
  });

  it('spreads them out one under another while open', () => {
    const layout = stackLayout([60, 90, 40], true);
    expect(layout.cards.map((card) => card.y)).toEqual([0, 60 + STACK_GAP, 150 + 2 * STACK_GAP]);
    expect(layout.height).toBe(190 + 2 * STACK_GAP);
    expect(layout.cards.every((card) => card.scale === 1 && card.height === null && card.shown)).toBe(true);
  });

  it('takes no room with no cards', () => {
    expect(stackLayout([], false)).toEqual({ height: 0, cards: [] });
  });
});
