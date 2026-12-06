export type EdgeSide = 'left' | 'right';

export const TAB_WIDTH = 26;
const DOT = 10;
const DOT_GAP = 12;
const DOT_PAD = 16;

export function tabHeight(dots: number): number {
  return 2 * DOT_PAD + Math.max(1, dots) * DOT + Math.max(0, dots - 1) * DOT_GAP;
}
