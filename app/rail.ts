import { WINDOW_NAME } from '../src/ui/window-name.ts';

export interface RailRow {
  window: string;
  title: string;
  kind: 'ui' | 'visual';
  open: boolean;
}

export const RAIL_CLOSED_WIDTH = 26;
export const RAIL_OPEN_WIDTH = 280;
const DOT = 10;
const DOT_GAP = 12;
const DOT_PAD = 16;

export function railRows(listed: unknown): RailRow[] {
  const windows = (listed as { windows?: unknown } | null)?.windows;
  if (!Array.isArray(windows)) return [];
  return windows.flatMap((it): RailRow[] => {
    const { window, title, kind, open } = (it ?? {}) as Record<string, unknown>;
    if (typeof window !== 'string' || !WINDOW_NAME.test(window)) return [];
    return [
      {
        window,
        title: typeof title === 'string' && title.trim() ? title.trim() : window,
        kind: kind === 'visual' ? 'visual' : 'ui',
        open: open === true,
      },
    ];
  });
}

export function matching(rows: readonly RailRow[], query: string): RailRow[] {
  const words = query.trim().toLocaleLowerCase();
  if (!words) return [...rows];
  return rows.filter((row) => row.title.toLocaleLowerCase().includes(words));
}

export function closedHeight(rows: readonly RailRow[]): number {
  const dots = rows.filter((row) => row.open).length;
  return 2 * DOT_PAD + Math.max(1, dots) * DOT + Math.max(0, dots - 1) * DOT_GAP;
}

export const LISTED_CHANGES: ReadonlySet<string> = new Set([
  'ui',
  'visual',
  'visual-closed',
  'window-closed',
  'window-deleted',
  'moved',
]);
