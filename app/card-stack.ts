export const STACK_GAP = 6;
export const STACK_PEEK = 8;
export const STACK_BEHIND = 2;
export const STACK_SHRINK = 0.05;
export const STACK_CLOSE_MS = 160;

export interface StackedCard {
  y: number;
  scale: number;
  height: number | null;
  shown: boolean;
}

export interface StackLayout {
  height: number;
  cards: StackedCard[];
}

export function stackLayout(heights: readonly number[], open: boolean): StackLayout {
  if (heights.length === 0) return { height: 0, cards: [] };
  if (open || heights.length === 1) {
    let y = 0;
    const cards = heights.map((height) => {
      const card = { y, scale: 1, height: null, shown: true };
      y += height + STACK_GAP;
      return card;
    });
    return { height: y - STACK_GAP, cards };
  }
  const front = heights[0] ?? 0;
  const cards = heights.map((_, index) => {
    const depth = Math.min(index, STACK_BEHIND);
    return {
      y: depth * STACK_PEEK,
      scale: 1 - depth * STACK_SHRINK,
      height: index === 0 ? null : front,
      shown: index <= STACK_BEHIND,
    };
  });
  return { height: front + Math.min(heights.length - 1, STACK_BEHIND) * STACK_PEEK, cards };
}
