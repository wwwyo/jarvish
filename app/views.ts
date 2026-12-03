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
