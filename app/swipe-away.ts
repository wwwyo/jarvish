export const SWIPE_SLOP = 8;
export const SWIPE_AWAY_SHARE = 0.35;
export const SWIPE_FLICK = 0.5;
export const SWIPE_QUIET_MS = 140;
export const SWIPE_OUT_MS = 180;
const LEFT_PULL = 0.25;
const LEFT_LIMIT = 24;
const FLICK_MIN = 3 * SWIPE_SLOP;

export type Settle = 'away' | 'back';

export function fingerX(deltaX: number, inverted: boolean): number {
  return inverted ? -deltaX : deltaX;
}

export function shownOffset(dx: number): number {
  return dx >= 0 ? dx : Math.max(dx * LEFT_PULL, -LEFT_LIMIT);
}

export function settle(dx: number, width: number, velocity: number): Settle {
  if (dx >= width * SWIPE_AWAY_SHARE) return 'away';
  if (dx >= FLICK_MIN && velocity >= SWIPE_FLICK) return 'away';
  return 'back';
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
      this.axis = Math.abs(this.dx) > Math.abs(this.dy) ? 'x' : 'y';
    }
    return this.axis === 'x' ? shownOffset(this.dx) : null;
  }

  get horizontal(): boolean {
    return this.axis === 'x';
  }

  end(width: number, velocity: number): Settle | null {
    return this.axis === 'x' ? settle(this.dx, width, velocity) : null;
  }
}
