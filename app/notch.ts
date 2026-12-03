// When the notch at the top of the screen opens into its card, how long it stays open once nobody speaks, how
// soon the voice is tried again, and where the glass goes under the card. Kept apart from the page (App.tsx, Notch.tsx) so
// it runs in tests.

import type { GlassPane } from './wrapper.ts';

export interface NotchInputs {
  /** A question Jarvis waits on. */
  asking: boolean;
  /** A turn is under way: the owner's words were taken and Jarvis is thinking, working or answering. */
  busy: boolean;
  /** The owner is talking and their words so far show, before the turn ends. */
  hearing: boolean;
  /** Jarvis is reading its answer aloud. */
  speaking: boolean;
  /**
   * When someone last spoke, in ms since the epoch: the owner's words heard, Jarvis's voice ending, or a turn
   * ending or something new coming in. Null when nothing has yet.
   */
  lastTalk: number | null;
  /** The owner closed it by a click since the last thing that opened it. */
  dismissed: boolean;
  /** The owner opened it by a click and has not closed it. */
  pinned: boolean;
  /** The text box has the focus, or the pointer rests on the open card. */
  engaged: boolean;
  now: number;
}

/** How long the card stays open after the last time someone spoke, before only the notch shows again. */
export const QUIET_CLOSE_MS = 60_000;

/**
 * Open while Jarvis has something for the owner (a question, the words it is hearing, a turn, its voice) and
 * until nobody has spoken for QUIET_CLOSE_MS, unless the owner closed it, and while the owner holds it open.
 * Each time the owner or Jarvis speaks, the wait starts again. Otherwise only the notch shows.
 */
export function notchOpen(inputs: NotchInputs): boolean {
  if (inputs.pinned || inputs.engaged) return true;
  if (inputs.dismissed) return false;
  if (inputs.asking || inputs.busy || inputs.hearing || inputs.speaking) return true;
  const closes = closesAt(inputs.lastTalk);
  return closes !== null && inputs.now < closes;
}

/** When the card closes by itself after the last time someone spoke, or null when nobody has. */
export function closesAt(lastTalk: number | null): number | null {
  return lastTalk === null ? null : lastTalk + QUIET_CLOSE_MS;
}

/**
 * Where the glass goes under the open card (src-tauri/src/glass.rs), from the card's box in the window and the
 * black top row's height: from a corner's radius above the bottom of the top row, so the glass's top corners
 * are hidden under the black, down to the card's rounded bottom. Null when there is no card under the row.
 */
export function glassPane(
  card: { x: number; y: number; width: number; height: number },
  bar: number,
  radius: number,
): GlassPane | null {
  const values = [card.x, card.y, card.width, card.height, bar, radius];
  if (values.some((value) => !Number.isFinite(value))) return null;
  const round = Math.max(0, radius);
  const top = Math.max(card.y, card.y + bar - round);
  const height = card.y + card.height - top;
  if (card.width <= 0 || height <= round) return null;
  return { x: card.x, y: top, width: card.width, height, radius: round };
}

const RETRY_MS = [2_000, 4_000, 8_000, 16_000, 30_000];

/**
 * How long to wait before joining the voice again after the `attempt`-th failure in a row (0 for the first).
 * The voice is always on, so a voice bot that is not running yet, or a line that dropped, is simply tried again,
 * less often the longer it stays away.
 */
export function retryDelay(attempt: number): number {
  return RETRY_MS[Math.min(Math.max(0, Math.floor(attempt)), RETRY_MS.length - 1)] as number;
}
