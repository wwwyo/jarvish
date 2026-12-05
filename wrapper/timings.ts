// How long each part of a turn took, written to the wrapper's log while debug mode is on, so the wait between the
// owner's last word and Jarvis's voice can be read part by part (debug_logs). The wrapper times its own part:
// from the message to the harness taking it, to the first step, the first words and the end. The panel sends its
// part for a turn started by voice: how long the turn took to close after the owner stopped, the words' way here,
// and from the first words to the first sentence's sound. Only numbers are written, never what was said.
import { z } from 'zod';

/** At most this many turns are timed at once; an older one that never ended is dropped. */
const MAX_TURNS = 20;

interface Marks {
  /** The message reached the wrapper. */
  received: number;
  /** It waited behind another message for this long. */
  queued: number;
  /** The harness was not running and started for this message. */
  cold: boolean;
  handed?: number;
  firstStep?: number;
  firstWords?: number;
}

/** What the panel measured for a turn started by voice, in milliseconds. */
export const panelTimingBody = z
  .object({
    turnId: z.string().min(1).max(100),
    /** From the owner's last sound to the turn closing with its words (end of turn, then the transcription). */
    closed: z.number().min(0).max(600_000).optional(),
    /** From the turn closing to the wrapper taking its words. */
    sent: z.number().min(0).max(600_000).optional(),
    /** From the turn closing to the answer's first words on the panel. */
    firstWords: z.number().min(0).max(600_000).optional(),
    /** From the turn closing to the first sentence (or piece) handed to the voice. */
    firstSentence: z.number().min(0).max(600_000).optional(),
    /** From the turn closing to the first sound of Jarvis's voice. */
    firstSound: z.number().min(0).max(600_000).optional(),
    /** How long the voice took to read that first piece into sound. */
    reading: z.number().min(0).max(600_000).optional(),
  })
  .strict();
export type PanelTiming = z.infer<typeof panelTimingBody>;

export class TurnTimings {
  readonly #on: () => boolean;
  readonly #log: (line: string) => void;
  readonly #now: () => number;
  readonly #turns = new Map<string, Marks>();

  constructor(options: { on: () => boolean; log?: (line: string) => void; now?: () => number }) {
    this.#on = options.on;
    this.#log = options.log ?? ((line) => console.error(line));
    this.#now = options.now ?? (() => performance.now());
  }

  now(): number {
    return this.#now();
  }

  /** A turn starts: its message arrived at `received` and the harness was (not) running. */
  start(turnId: string, received: number, cold: boolean): void {
    if (!this.#on()) return;
    this.#turns.set(turnId, { received, queued: this.#now() - received, cold });
    for (const old of this.#turns.keys()) {
      if (this.#turns.size <= MAX_TURNS) break;
      this.#turns.delete(old);
    }
  }

  handed(turnId: string): void {
    const marks = this.#turns.get(turnId);
    if (marks) marks.handed ??= this.#now() - marks.received;
  }

  step(turnId: string): void {
    const marks = this.#turns.get(turnId);
    if (marks) marks.firstStep ??= this.#now() - marks.received;
  }

  words(turnId: string): void {
    const marks = this.#turns.get(turnId);
    if (marks) marks.firstWords ??= this.#now() - marks.received;
  }

  /** The turn ended: one line for it. */
  end(turnId: string, reason: string): void {
    const marks = this.#turns.get(turnId);
    if (!marks) return;
    this.#turns.delete(turnId);
    const parts = [
      `waited ${ms(marks.queued)} in line`,
      marks.handed === undefined
        ? 'never handed over'
        : `handed over at ${ms(marks.handed)}${marks.cold ? ' (Claude Code was not running and started for it)' : ''}`,
      marks.firstStep === undefined ? 'no step' : `first step at ${ms(marks.firstStep)}`,
      marks.firstWords === undefined ? 'no words' : `first words at ${ms(marks.firstWords)}`,
      `${reason} at ${ms(this.#now() - marks.received)}`,
    ];
    this.#log(`[jarvis] timing ${short(turnId)}: ${parts.join(', ')}`);
  }

  /** What the panel measured for a voice turn: one line, apart from the wrapper's. */
  panel(timing: PanelTiming): void {
    if (!this.#on()) return;
    const parts = [
      timing.closed === undefined ? null : `the turn closed ${ms(timing.closed)} after the owner's last sound`,
      timing.sent === undefined ? null : `its words reached Jarvis at ${ms(timing.sent)}`,
      timing.firstWords === undefined ? null : `first words back at ${ms(timing.firstWords)}`,
      timing.firstSentence === undefined ? null : `first piece to the voice at ${ms(timing.firstSentence)}`,
      timing.firstSound === undefined ? null : `first sound at ${ms(timing.firstSound)}`,
      timing.reading === undefined ? null : `reading that piece took ${ms(timing.reading)}`,
    ].filter((part) => part !== null);
    this.#log(`[jarvis] timing ${short(timing.turnId)} (voice, from the turn closing): ${parts.join(', ')}`);
  }
}

function ms(value: number): string {
  return value < 1000 ? `${Math.round(value)}ms` : `${(value / 1000).toFixed(2)}s`;
}

function short(turnId: string): string {
  return turnId.slice(0, 8);
}
