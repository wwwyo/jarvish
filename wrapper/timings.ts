// How long each part of a turn took, written to the wrapper's log while debug mode is on, so the wait between the
// owner's last word and Jarvis's voice can be read part by part (debug_logs, which: "timings"). The wrapper times its
// own part: from the message to the harness taking it, to the first step, the first words and the end. The harness
// adds what happened inside it (harness): how long Claude Code took to send the model its request and where that
// time went, the model's first token, how long it thought, the requests and steps before the first words, the
// slowest step, the prompt cache, the model and its effort. The panel sends its part for a turn started by voice:
// how long the turn took to close after the owner stopped, the words' way here, and from the first words to the
// first sentence's sound. Only numbers and names are written, never what was said.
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
  /** What the harness measured inside it. */
  harness?: HarnessTiming;
}

/** What a harness measured of a turn, in milliseconds from when it took the words. Every part is optional. */
export interface HarnessTiming {
  /** Its first request to the model went out (Claude Code's own preparation: hooks, the prompt, the tools). */
  request?: number;
  /** Where the time before that request went, the largest parts first. */
  requestParts?: { name: string; ms: number }[];
  /** The model's first token of the turn (thinking included). */
  firstToken?: number;
  /** How long the model thought before its first words. */
  thought?: number;
  /** The requests to the model up to the first words (each step costs one more). */
  requests?: number;
  /** The steps taken before the first words, by tool name. */
  stepsBefore?: string[];
  /** The slowest step of the turn: its permission question (or auto mode's check) and its run. */
  slowestStep?: { name: string; ms: number };
  /** The first request's prompt: read from the cache, written to it, and sent without it, in tokens. */
  cache?: { read: number; written: number; fresh: number };
  model?: string;
  effort?: string;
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
    /** Smart Turn was sure the owner had finished; false when silence alone ended the turn (the longer wait). */
    complete: z.boolean().optional(),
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

  /** True while debug mode times the turns. */
  get on(): boolean {
    return this.#on();
  }

  /** What the harness measured inside it, written with the turn's line. */
  harness(turnId: string, timing: HarnessTiming): void {
    const marks = this.#turns.get(turnId);
    if (marks) marks.harness = timing;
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
    const inside = marks.harness ? harnessParts(marks.harness) : [];
    const harness = inside.length > 0 ? `; inside Claude Code (from taking the words): ${inside.join(', ')}` : '';
    this.#log(`[jarvis] timing ${short(turnId)}: ${parts.join(', ')}${harness}`);
  }

  /** What the panel measured for a voice turn: one line, apart from the wrapper's. */
  panel(timing: PanelTiming): void {
    if (!this.#on()) return;
    const parts = [
      timing.closed === undefined
        ? null
        : `the turn closed ${ms(timing.closed)} after the owner's last sound${closedBy(timing.complete)}`,
      timing.sent === undefined ? null : `its words reached Jarvis at ${ms(timing.sent)}`,
      timing.firstWords === undefined ? null : `first words back at ${ms(timing.firstWords)}`,
      timing.firstSentence === undefined ? null : `first piece to the voice at ${ms(timing.firstSentence)}`,
      timing.firstSound === undefined ? null : `first sound at ${ms(timing.firstSound)}`,
      timing.reading === undefined ? null : `reading that piece took ${ms(timing.reading)}`,
    ].filter((part) => part !== null);
    this.#log(`[jarvis] timing ${short(timing.turnId)} (voice, from the turn closing): ${parts.join(', ')}`);
  }
}

function closedBy(complete: boolean | undefined): string {
  if (complete === undefined) return '';
  return complete ? ' (Smart Turn was sure)' : ' (silence ended it: Smart Turn was not sure)';
}

function harnessParts(t: HarnessTiming): string[] {
  const parts: string[] = [];
  if (t.request !== undefined) {
    const where = (t.requestParts ?? []).map((part) => `${part.name} ${ms(part.ms)}`).join(', ');
    parts.push(`request sent at ${ms(t.request)}${where ? ` (${where})` : ''}`);
  }
  if (t.firstToken !== undefined) parts.push(`first token at ${ms(t.firstToken)}`);
  if (t.thought !== undefined && t.thought > 0) parts.push(`thought ${ms(t.thought)} before the words`);
  if (t.requests !== undefined) parts.push(`${t.requests} model request${t.requests === 1 ? '' : 's'} to the words`);
  if (t.stepsBefore && t.stepsBefore.length > 0) parts.push(`steps before the words: ${t.stepsBefore.join(', ')}`);
  if (t.slowestStep) parts.push(`slowest step ${t.slowestStep.name} ${ms(t.slowestStep.ms)}`);
  if (t.cache) {
    parts.push(
      `cache ${tokens(t.cache.read)} read, ${tokens(t.cache.written)} written, ${tokens(t.cache.fresh)} uncached`,
    );
  }
  if (t.model) parts.push(`model ${t.model}${t.effort ? ` (effort ${t.effort})` : ''}`);
  else if (t.effort) parts.push(`effort ${t.effort}`);
  return parts;
}

function tokens(count: number): string {
  return count < 1000 ? `${count}` : `${(count / 1000).toFixed(1)}k`;
}

function ms(value: number): string {
  return value < 1000 ? `${Math.round(value)}ms` : `${(value / 1000).toFixed(2)}s`;
}

function short(turnId: string): string {
  return turnId.slice(0, 8);
}
