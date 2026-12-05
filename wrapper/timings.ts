import { z } from 'zod';

const MAX_TURNS = 20;

interface Marks {
  received: number;
  queued: number;
  cold: boolean;
  handed?: number;
  firstStep?: number;
  firstWords?: number;
}

export const panelTimingBody = z
  .object({
    turnId: z.string().min(1).max(100),
    closed: z.number().min(0).max(600_000).optional(),
    sent: z.number().min(0).max(600_000).optional(),
    firstWords: z.number().min(0).max(600_000).optional(),
    firstSentence: z.number().min(0).max(600_000).optional(),
    firstSound: z.number().min(0).max(600_000).optional(),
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
