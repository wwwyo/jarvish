// What one turn took inside Claude Code, for the timing line debug mode writes (timings.ts): from the moment the
// harness gave it the words, when the model's first token came, how long it thought, how many requests and which
// steps came before the first words, the slowest step, the first request's prompt cache, the model and its effort.
// Claude Code's own measure of its preparation before the first request (time_to_request_ms and, when
// CLAUDE_CODE_EMIT_STARTUP_TIMING is set, its phases) comes with the turn's result. Only numbers and names.

import type { HarnessTiming } from '../timings.ts';

/** The largest parts of Claude Code's preparation that are written. */
const PARTS = 4;
/** Parts shorter than this say nothing about the wait. */
const PART_MIN_MS = 20;

interface Usage {
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  input_tokens?: number | null;
}

/** The fields of a result the clock reads; Claude Code leaves out what it did not measure. */
export interface ResultTiming {
  ttft_ms?: number;
  time_to_request_ms?: number;
  time_to_request_phases_ms?: unknown;
}

export class TurnClock {
  readonly #now: () => number;
  readonly #handed: number;
  #firstToken?: number;
  #words?: number;
  #requests = 0;
  #thought = 0;
  readonly #thinking = new Map<number, number>();
  readonly #steps = new Map<string, { name: string; at: number }>();
  readonly #stepsBefore: string[] = [];
  #slowest?: { name: string; ms: number };
  #cache?: HarnessTiming['cache'];
  #model?: string;
  #effort?: string;

  constructor(now: () => number) {
    this.#now = now;
    this.#handed = now();
  }

  /** A request's answer began (message_start of the main thread). */
  answer(model: unknown, usage: Usage | undefined): void {
    if (this.#words === undefined) this.#requests += 1;
    if (this.#firstToken === undefined) this.#firstToken = this.#now() - this.#handed;
    if (!this.#model && typeof model === 'string' && model) this.#model = model;
    if (!this.#cache && usage) {
      this.#cache = {
        read: usage.cache_read_input_tokens ?? 0,
        written: usage.cache_creation_input_tokens ?? 0,
        fresh: usage.input_tokens ?? 0,
      };
    }
  }

  /** A content block began: thinking is timed until its end. */
  block(index: number, type: string): void {
    if (this.#words !== undefined) return;
    if (type === 'thinking' || type === 'redacted_thinking') this.#thinking.set(index, this.#now());
  }

  blockEnd(index: number): void {
    const started = this.#thinking.get(index);
    if (started === undefined) return;
    this.#thinking.delete(index);
    this.#thought += this.#now() - started;
  }

  /** The first words of the reply. */
  words(): void {
    if (this.#words === undefined) this.#words = this.#now() - this.#handed;
  }

  stepStart(id: string | undefined, name: string): void {
    if (this.#words === undefined) this.#stepsBefore.push(name);
    if (id) this.#steps.set(id, { name, at: this.#now() });
  }

  stepEnd(id: string | undefined): void {
    const step = id ? this.#steps.get(id) : undefined;
    if (!step || !id) return;
    this.#steps.delete(id);
    const took = this.#now() - step.at;
    if (!this.#slowest || took > this.#slowest.ms) this.#slowest = { name: step.name, ms: took };
  }

  /** The effort the turn ran at, as Claude Code's hooks tell it. */
  effort(effort: unknown): void {
    const level = (effort as { level?: unknown } | undefined)?.level;
    if (typeof level === 'string' && level) this.#effort = level;
  }

  report(result: ResultTiming): HarnessTiming {
    const timing: HarnessTiming = {};
    if (typeof result.time_to_request_ms === 'number') timing.request = result.time_to_request_ms;
    const parts = partsOf(result.time_to_request_phases_ms);
    if (parts.length > 0) timing.requestParts = parts;
    const firstToken = typeof result.ttft_ms === 'number' ? result.ttft_ms : this.#firstToken;
    if (firstToken !== undefined) timing.firstToken = firstToken;
    if (this.#thought > 0) timing.thought = this.#thought;
    if (this.#requests > 0) timing.requests = this.#requests;
    if (this.#stepsBefore.length > 0) timing.stepsBefore = [...this.#stepsBefore];
    if (this.#slowest) timing.slowestStep = this.#slowest;
    if (this.#cache) timing.cache = this.#cache;
    if (this.#model) timing.model = this.#model;
    if (this.#effort) timing.effort = this.#effort;
    return timing;
  }
}

/** The largest phases of Claude Code's preparation, the largest first. */
function partsOf(phases: unknown): { name: string; ms: number }[] {
  if (!phases || typeof phases !== 'object') return [];
  return Object.entries(phases as Record<string, unknown>)
    .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] >= PART_MIN_MS)
    .map(([name, ms]) => ({ name, ms }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, PARTS);
}
