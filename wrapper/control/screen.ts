export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Area = 'full' | 'left' | 'right' | 'top' | 'bottom' | 'center';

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

export function windowFrame(data: unknown, id: string): Rect | null {
  const windows = Array.isArray(data) ? data : [];
  const window = windows.find(
    (item) => item && typeof item === 'object' && (item as Record<string, unknown>).id === id,
  );
  return window ? rectOf((window as Record<string, unknown>).bounds) : null;
}

export function windowIdOf(data: unknown): string | null {
  const target = data && typeof data === 'object' ? (data as Record<string, unknown>).target : null;
  const id = target && typeof target === 'object' ? (target as Record<string, unknown>).id : null;
  return typeof id === 'string' && id ? id : null;
}

export function holds(display: Rect, frame: Rect): boolean {
  const x = frame.x + frame.width / 2;
  const y = frame.y + frame.height / 2;
  return x >= display.x && x < display.x + display.width && y >= display.y && y < display.y + display.height;
}

function rectOf(value: unknown): Rect | null {
  if (!value || typeof value !== 'object') return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  if ([x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n)) && (width as number) > 0) {
    return { x: x as number, y: y as number, width: width as number, height: height as number };
  }
  return null;
}
