// Where the glass goes under the notch's open card, how soon the voice is tried again, and what the notch's signal
// shows. Kept apart from the page (App.tsx, Notch.tsx) so it runs in tests. The card itself opens only when the
// owner clicks the notch, never by itself (App.tsx).

import type { GlassPane } from './wrapper.ts';

/** The top row's controls (App.tsx NotchControls): a click on them is theirs alone. */
export const NOTCH_CONTROLS = '.notch-controls';

/**
 * Whether a click on the notch opens its card: only while it is closed, and never a click on its controls. The
 * microphone only mutes or unmutes, so a click on it, or on the room around it in the controls, leaves the notch
 * closed. `target` is the clicked element (anything with `closest`, so it runs in tests).
 */
export function opensOnClick(open: boolean, target: { closest(selector: string): unknown } | null): boolean {
  if (open) return false;
  return !target?.closest(NOTCH_CONTROLS);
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

/**
 * What the notch's signal shows, by how it moves: the panel says no state in words (Notch.tsx, styles.css). What
 * Jarvis is doing comes first; while it does nothing, what the voice is doing.
 */
export type SignalState =
  /** Not connected to Jarvis yet: grey bars breathing together. */
  | 'offline'
  /** The voice is starting or downloading what it needs: one bar rises after another, left to right. */
  | 'starting'
  /** The voice cannot listen (no microphone, not allowed, gone): a flat dim line that blinks out now and then. */
  | 'deaf'
  /** The owner muted the microphone: a flat line, still. */
  | 'muted'
  /** Listening as always: the bars follow what is heard and stand still while nothing is. */
  | 'listening'
  /**
   * The owner is talking and their words are being taken down: the bars follow the voice, each its own way and
   * well past their rest, a ripple runs through them between words.
   */
  | 'hearing'
  /** The owner just finished: for a moment the bars stand still, so it shows that what they said was taken. */
  | 'heard'
  /**
   * Jarvis answered with a reaction instead of words (conversation_react): the bars hop once together, a nod, and
   * come back to rest.
   */
  | 'reacted'
  /** Jarvis thinks: the bars draw into a ring of dots that turns slowly. */
  | 'thinking'
  /** Jarvis works a step: the ring turns fast, its dots pulsing. */
  | 'working'
  /**
   * Jarvis answers: while it reads aloud the bars follow its voice as a wave, whatever else it is doing; otherwise a
   * wave runs through them while the words come in.
   */
  | 'answering'
  /** Jarvis waits on the owner's answer: amber bars that beat together. */
  | 'waiting';

export interface SignalInputs {
  connected: boolean;
  /** What Jarvis is doing (conversation.ts orbState). */
  orb: 'offline' | 'idle' | 'thinking' | 'working' | 'answering' | 'waiting';
  voice: 'preparing' | 'joining' | 'on' | 'away' | 'denied' | 'unsupported' | 'muted';
  muted: boolean;
  hearing: boolean;
  /** The owner's turn just ended (HEARD_HOLD_MS): it shows before Jarvis starts thinking. */
  heard?: boolean;
  /** Jarvis is reading aloud now, which goes on after its turn has ended or while it works a step. */
  speaking?: boolean;
  /** Jarvis just answered with a reaction (REACTED_HOLD_MS), in place of reading anything aloud. */
  reacted?: boolean;
}

/** How long the bars stand still once the owner's turn ends, before Jarvis's own motion takes over. */
export const HEARD_HOLD_MS = 700;

/** How long the bars take for their nod once Jarvis answers with a reaction. */
export const REACTED_HOLD_MS = 900;

export function signalOf(inputs: SignalInputs): SignalState {
  if (!inputs.connected || inputs.orb === 'offline') return 'offline';
  if (inputs.reacted && inputs.orb !== 'waiting' && !inputs.speaking && !inputs.hearing) return 'reacted';
  if (inputs.heard && inputs.orb !== 'waiting' && inputs.orb !== 'answering') return 'heard';
  if (inputs.orb === 'waiting') return 'waiting';
  // Jarvis's voice moves the bars whenever it is heard: its reading runs behind the words, past the turn's end.
  if (inputs.speaking) return 'answering';
  if (inputs.orb !== 'idle') return inputs.orb;
  if (inputs.muted || inputs.voice === 'muted') return 'muted';
  if (inputs.voice === 'preparing' || inputs.voice === 'joining') return 'starting';
  if (inputs.voice !== 'on') return 'deaf';
  return inputs.hearing ? 'hearing' : 'listening';
}
