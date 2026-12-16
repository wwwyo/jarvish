export type EdgeSide = 'left' | 'right';

export const TAB_WIDTH = 20;
const DOT = 7;
const DOT_GAP = 9;
const DOT_PAD = 12;

export function tabHeight(dots: number): number {
  return 2 * DOT_PAD + Math.max(1, dots) * DOT + Math.max(0, dots - 1) * DOT_GAP;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Laid {
  offsetLeft: number;
  offsetTop: number;
  offsetWidth: number;
  offsetHeight: number;
  offsetParent: object | null;
}

const isLaid = (it: object | null): it is Laid => it !== null && 'offsetLeft' in it;

export function untransformedBox(element: Laid): Box {
  let x = 0;
  let y = 0;
  for (let at: Laid | null = element; at; at = isLaid(at.offsetParent) ? at.offsetParent : null) {
    x += at.offsetLeft;
    y += at.offsetTop;
  }
  return { x, y, width: element.offsetWidth, height: element.offsetHeight };
}

export function boxesWithin(whole: Laid, parts: readonly Laid[]): Box[] {
  const origin = untransformedBox(whole);
  return parts.map((part) => {
    const box = untransformedBox(part);
    return { ...box, x: box.x - origin.x, y: box.y - origin.y };
  });
}
