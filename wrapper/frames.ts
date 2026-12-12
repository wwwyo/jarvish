import { randomUUID } from 'node:crypto';

import type { FrameMethod, LiveEvent } from './events.ts';

export type FrameAnswer = { ok: true; result: unknown } | { ok: false; message: string };

const MAX_CHANGES = 50;
const MAX_ERRORS = 10;

export interface FrameCall {
  callId: string;
  space: string;
  frameId: string;
  method: FrameMethod;
  input: unknown;
}

interface Pending {
  call: FrameCall;
  settle(answer: FrameAnswer): void;
}

export class FrameBridge {
  readonly #broadcast: (event: LiveEvent) => number;
  readonly #timeoutMs: number;
  readonly #pending = new Map<string, Pending>();
  readonly #changes = new Map<string, unknown[]>();
  readonly #errors = new Map<string, string[]>();

  constructor(broadcast: (event: LiveEvent) => number, timeoutMs = 15_000) {
    this.#broadcast = broadcast;
    this.#timeoutMs = timeoutMs;
  }

  failed(frameId: string, errors: readonly string[]): void {
    const kept = this.#errors.get(frameId) ?? [];
    this.#errors.set(frameId, [...kept, ...errors.filter((it) => !kept.includes(it))].slice(-MAX_ERRORS));
  }

  errorsOf(frameId: string): string[] {
    return this.#errors.get(frameId) ?? [];
  }

  call(space: string, frameId: string, method: FrameMethod, input: unknown): Promise<FrameAnswer> {
    const call: FrameCall = { callId: randomUUID(), space, frameId, method, input };
    return new Promise<FrameAnswer>((resolve) => {
      const timer = setTimeout(
        () => settle({ ok: false, message: 'The space did not answer. Check that Jarvis is open.' }),
        this.#timeoutMs,
      );
      const settle = (answer: FrameAnswer) => {
        if (!this.#pending.delete(call.callId)) return;
        clearTimeout(timer);
        resolve(answer);
      };
      this.#pending.set(call.callId, { call, settle });
      const listening = this.#broadcast({ type: 'frame-call', ...call });
      if (listening === 0) settle({ ok: false, message: 'Jarvis is not open, so the frame cannot be reached.' });
    });
  }

  waiting(space: string): FrameCall[] {
    return [...this.#pending.values()].flatMap(({ call }) => (call.space === space ? [call] : []));
  }

  answer(callId: string, answer: FrameAnswer): boolean {
    const pending = this.#pending.get(callId);
    if (!pending) return false;
    pending.settle(answer);
    return true;
  }

  record(frameId: string, changes: readonly unknown[]): void {
    const kept = [...(this.#changes.get(frameId) ?? []), ...changes];
    this.#changes.set(frameId, kept.slice(-MAX_CHANGES));
  }

  take(frameId: string, maxChars = Number.POSITIVE_INFINITY): TakenChanges {
    const kept = this.#changes.get(frameId) ?? [];
    const changes: unknown[] = [];
    let used = 2;
    for (const change of kept) {
      const size = JSON.stringify(change ?? null).length + 1;
      if (used + size <= maxChars) {
        changes.push(change);
        used += size;
      } else if (changes.length === 0) {
        const note = tooLarge(change);
        changes.push(note);
        used += JSON.stringify(note).length + 1;
      } else break;
    }
    const left = kept.slice(changes.length);
    if (left.length > 0) this.#changes.set(frameId, left);
    else this.#changes.delete(frameId);
    return { changes, left: left.length };
  }

  forget(frameId: string): void {
    this.#changes.delete(frameId);
    this.#errors.delete(frameId);
  }
}

export interface TakenChanges {
  changes: unknown[];
  left: number;
}

function tooLarge(change: unknown): Record<string, unknown> {
  const ref = change && typeof change === 'object' ? (change as Record<string, unknown>).ref : undefined;
  return {
    ...(typeof ref === 'string' && ref.length <= 200 ? { ref } : {}),
    note: 'These changes were too large, so their contents were left out. Read the current values with frame_read (components) or frame_query.',
  };
}
