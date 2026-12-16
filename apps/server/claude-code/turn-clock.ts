import type { FirstCall, HarnessTiming } from '../timings.ts';

const PARTS = 4;
const PART_MIN_MS = 20;

interface Usage {
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  input_tokens?: number | null;
}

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
  #firstCallId?: string;
  #firstCall?: FirstCall;
  #cache?: HarnessTiming['cache'];
  #model?: string;
  #effort?: string;

  constructor(now: () => number) {
    this.#now = now;
    this.#handed = now();
  }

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

  words(): void {
    if (this.#words === undefined) this.#words = this.#now() - this.#handed;
  }

  stepStart(id: string | undefined, name: string): void {
    if (this.#words === undefined) this.#stepsBefore.push(name);
    if (id) this.#steps.set(id, { name, at: this.#now() });
    if (id && !this.#firstCall && name.startsWith('mcp__')) {
      this.#firstCallId = id;
      this.#firstCall = { name, start: this.#now() - this.#handed };
    }
  }

  decided(id: string | undefined): void {
    if (this.#firstCall && id === this.#firstCallId) this.#firstCall.decided ??= this.#now() - this.#handed;
  }

  stepEnd(id: string | undefined): void {
    if (this.#firstCall && id === this.#firstCallId) this.#firstCall.done ??= this.#now() - this.#handed;
    const step = id ? this.#steps.get(id) : undefined;
    if (!step || !id) return;
    this.#steps.delete(id);
    const took = this.#now() - step.at;
    if (!this.#slowest || took > this.#slowest.ms) this.#slowest = { name: step.name, ms: took };
  }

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
    if (this.#firstCall) timing.firstCall = { ...this.#firstCall };
    if (this.#cache) timing.cache = this.#cache;
    if (this.#model) timing.model = this.#model;
    if (this.#effort) timing.effort = this.#effort;
    return timing;
  }
}

function partsOf(phases: unknown): { name: string; ms: number }[] {
  if (!phases || typeof phases !== 'object') return [];
  return Object.entries(phases as Record<string, unknown>)
    .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] >= PART_MIN_MS)
    .map(([name, ms]) => ({ name, ms }))
    .sort((a, b) => b.ms - a.ms)
    .slice(0, PARTS);
}
