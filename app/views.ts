// The windows the UI pieces and visuals show in, one per subject (src/ui/blocks.ts): their labels, and which
// events are new enough to open one. Pure, so it is tested without the app.
import { WINDOW_NAME } from '../src/ui/window-name.ts';
import type { StoredEvent } from './wrapper.ts';

/** A subject's window is labelled `view-<name>` (the same rule in src-tauri/src/main.rs). */
export const VIEW_PREFIX = 'view-';

/** The subject a window's label names, or null for a window that is not a subject's (the panel, the settings). */
export function windowOfLabel(label: string): string | null {
  if (!label.startsWith(VIEW_PREFIX)) return null;
  const window = label.slice(VIEW_PREFIX.length);
  return WINDOW_NAME.test(window) ? window : null;
}

/** How many windows the app opens again when it starts: as many as fit set off from each other (main.rs). */
export const REOPEN_MAX = 8;

/**
 * The windows to open again when the app starts, from the wrapper's list (the one last added to or redrawn last):
 * the newest REOPEN_MAX, oldest first, so the newest ends up in front. Anything not shaped like a window is left
 * out.
 */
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

/** When this page opened; events stored before it are a replay of the conversation. */
const OPENED_AT = Date.now();
/** The wrapper's clock and the page's may be a little apart. */
const CLOCK_SLACK_MS = 2_000;

/**
 * Whether an event happened while this page was open, not read back from before: only those open a window or
 * close one, so reading the conversation back never brings old windows up.
 */
export function isLive(event: Pick<StoredEvent, 'at'>, openedAt = OPENED_AT): boolean {
  const at = event.at ? Date.parse(event.at) : Number.NaN;
  return Number.isFinite(at) && at >= openedAt - CLOCK_SLACK_MS;
}
