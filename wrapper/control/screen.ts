// Small helpers for where a window goes: the displays agent-desktop lists, and a part of one of them.

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Area = 'full' | 'left' | 'right' | 'top' | 'bottom' | 'center';

/**
 * The displays from `list-displays`, the main one first. Each display's usable area (without the menu bar and
 * the Dock) is used when it is given, else its whole bounds.
 */
export function displayRects(data: unknown): Rect[] {
  const list = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as Record<string, unknown>).displays)
      ? ((data as Record<string, unknown>).displays as unknown[])
      : [];
  const displays = list.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const display = item as Record<string, unknown>;
    const rect =
      rectOf(display.visible_bounds) ??
      rectOf(display.work_area) ??
      rectOf(display.visible_frame) ??
      rectOf(display.bounds) ??
      rectOf(display.frame) ??
      rectOf(display);
    if (!rect) return [];
    const main = display.is_main === true || display.main === true || display.primary === true;
    return [{ rect, main }];
  });
  return [...displays.filter((d) => d.main), ...displays.filter((d) => !d.main)].map((d) => d.rect);
}

export function areaOf(display: Rect, area: Area): Rect {
  const halfWidth = Math.floor(display.width / 2);
  const halfHeight = Math.floor(display.height / 2);
  switch (area) {
    case 'full':
      return display;
    case 'left':
      return { ...display, width: halfWidth };
    case 'right':
      return { ...display, x: display.x + halfWidth, width: display.width - halfWidth };
    case 'top':
      return { ...display, height: halfHeight };
    case 'bottom':
      return { ...display, y: display.y + halfHeight, height: display.height - halfHeight };
    case 'center': {
      const width = Math.floor(display.width * 0.7);
      const height = Math.floor(display.height * 0.8);
      return {
        x: display.x + Math.floor((display.width - width) / 2),
        y: display.y + Math.floor((display.height - height) / 2),
        width,
        height,
      };
    }
  }
}

function rectOf(value: unknown): Rect | null {
  if (!value || typeof value !== 'object') return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  if ([x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n)) && (width as number) > 0) {
    return { x: x as number, y: y as number, width: width as number, height: height as number };
  }
  return null;
}
