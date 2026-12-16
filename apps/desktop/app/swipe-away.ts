export const SWIPE_SLOP = 8;
export const SWIPE_AWAY_SHARE = 0.35;
export const SWIPE_QUIET_MS = 140;
export const SWIPE_OUT_MS = 180;
const DOWN_PULL = 0.25;
const DOWN_LIMIT = 24;
const FOOT_SLACK = 1;

export type Settle = 'away' | 'back';

export interface ScrollBox {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export function fingerY(deltaY: number, inverted: boolean): number {
  return inverted ? -deltaY : deltaY;
}

export function shownOffset(dy: number): number {
  return dy <= 0 ? dy : Math.min(dy * DOWN_PULL, DOWN_LIMIT);
}

export function settle(dy: number, height: number): Settle {
  return -dy >= height * SWIPE_AWAY_SHARE ? 'away' : 'back';
}

export function scrollTakes(boxes: readonly ScrollBox[], down: boolean): boolean {
  return boxes.some((box) =>
    down ? box.scrollTop + box.clientHeight < box.scrollHeight - FOOT_SLACK : box.scrollTop > FOOT_SLACK,
  );
}

export class Swipe {
  private dx = 0;
  private dy = 0;
  private axis: 'x' | 'y' | null = null;

  move(dx: number, dy: number): number | null {
    this.dx += dx;
    this.dy += dy;
    if (this.axis === null) {
      if (Math.abs(this.dx) < SWIPE_SLOP && Math.abs(this.dy) < SWIPE_SLOP) return null;
      this.axis = Math.abs(this.dy) > Math.abs(this.dx) ? 'y' : 'x';
    }
    return this.axis === 'y' ? shownOffset(this.dy) : null;
  }

  get vertical(): boolean {
    return this.axis === 'y';
  }

  end(height: number): Settle | null {
    return this.axis === 'y' ? settle(this.dy, height) : null;
  }
}
