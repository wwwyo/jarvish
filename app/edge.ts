export type EdgeSide = 'left' | 'right';

export const TAB_WIDTH = 20;
const DOT = 7;
const DOT_GAP = 9;
const DOT_PAD = 12;

export function tabHeight(dots: number): number {
  return 2 * DOT_PAD + Math.max(1, dots) * DOT + Math.max(0, dots - 1) * DOT_GAP;
}
