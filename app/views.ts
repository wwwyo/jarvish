import { WINDOWS } from '../src/desktop.ts';
import { WINDOW_NAME } from '../src/ui/window-name.ts';
import type { StoredEvent } from './wrapper.ts';

export const VIEW_PREFIX = WINDOWS.viewPrefix;

export function windowOfLabel(label: string): string | null {
  if (!label.startsWith(VIEW_PREFIX)) return null;
  const window = label.slice(VIEW_PREFIX.length);
  return WINDOW_NAME.test(window) ? window : null;
}

export const REOPEN_MAX = 8;

export function toReopen(listed: unknown): { window: string; title: string | null }[] {
  const windows = (listed as { windows?: unknown } | null)?.windows;
  if (!Array.isArray(windows)) return [];
  return windows
    .flatMap((it): { window: string; title: string | null }[] => {
      const { window, title } = (it ?? {}) as { window?: unknown; title?: unknown };
      if (typeof window !== 'string' || !WINDOW_NAME.test(window)) return [];
      return [{ window, title: typeof title === 'string' && title.trim() ? title : null }];
    })
    .slice(-REOPEN_MAX);
}

const OPENED_AT = Date.now();
const CLOCK_SLACK_MS = 2_000;

export function isLive(event: Pick<StoredEvent, 'at'>, openedAt = OPENED_AT): boolean {
  const at = event.at ? Date.parse(event.at) : Number.NaN;
  return Number.isFinite(at) && at >= openedAt - CLOCK_SLACK_MS;
}
