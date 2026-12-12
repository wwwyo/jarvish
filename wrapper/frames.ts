import { randomUUID } from 'node:crypto';

import type { Conversations } from './conversations.ts';
import type { FrameMethod } from './events.ts';

export type FrameAnswer = { ok: true; result: unknown } | { ok: false; message: string };

const MAX_CHANGES = 50;
const MAX_ERRORS = 10;
const MAX_REPORTS = 3;
const ERROR_WAIT_MS = 1_500;

interface Pending {
  conversationId: string;
  settle(answer: FrameAnswer): void;
}

export class FrameBridge {
  readonly #conversations: Conversations;
  readonly #timeoutMs: number;
  readonly #pending = new Map<string, Pending>();
  readonly #changes = new Map<string, unknown[]>();
  readonly #errorWaitMs: number;
  readonly #errors = new Map<string, string[]>();
  readonly #waiting = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #reported = new Set<string>();
  readonly #reports = new Map<string, number>();

  constructor(conversations: Conversations, timeoutMs = 15_000, errorWaitMs = ERROR_WAIT_MS) {
    this.#conversations = conversations;
    this.#timeoutMs = timeoutMs;
    this.#errorWaitMs = errorWaitMs;
  }

  failed(conversationId: string, frameId: string, errors: readonly string[]): void {
    const key = keyOf(conversationId, frameId);
    const kept = this.#errors.get(key) ?? [];
    this.#errors.set(key, [...kept, ...errors.filter((it) => !kept.includes(it))].slice(-MAX_ERRORS));
    if (this.#reported.has(key) || this.#waiting.has(key) || (this.#reports.get(key) ?? 0) >= MAX_REPORTS) return;
    this.#waiting.set(
      key,
      setTimeout(() => {
        this.#waiting.delete(key);
        const failures = this.#errors.get(key);
        const title = this.#conversations.frameTitle(conversationId, frameId);
        if (!failures || title === null) return;
        this.#reported.add(key);
        this.#reports.set(key, (this.#reports.get(key) ?? 0) + 1);
        void this.#conversations
          .report(
            conversationId,
            { frame: frameId },
            failureReport(frameId, title, failures),
            () => this.#errors.has(key) && this.#conversations.frameTitle(conversationId, frameId) !== null,
          )
          .catch(() => false);
      }, this.#errorWaitMs),
    );
  }

  errorsOf(conversationId: string, frameId: string): string[] {
    return this.#errors.get(keyOf(conversationId, frameId)) ?? [];
  }

  call(conversationId: string, frameId: string, method: FrameMethod, input: unknown): Promise<FrameAnswer> {
    const callId = randomUUID();
    return new Promise<FrameAnswer>((resolve) => {
      const timer = setTimeout(
        () => settle({ ok: false, message: 'The panel did not answer. Check that it is open.' }),
        this.#timeoutMs,
      );
      const settle = (answer: FrameAnswer) => {
        if (!this.#pending.delete(callId)) return;
        clearTimeout(timer);
        resolve(answer);
      };
      this.#pending.set(callId, { conversationId, settle });
      const listening = this.#conversations.broadcast(conversationId, {
        type: 'frame-call',
        callId,
        frameId,
        method,
        input,
      });
      if (listening === 0) settle({ ok: false, message: 'The panel is not open, so the frame cannot be reached.' });
    });
  }

  answer(conversationId: string, callId: string, answer: FrameAnswer): boolean {
    const pending = this.#pending.get(callId);
    if (!pending || pending.conversationId !== conversationId) return false;
    pending.settle(answer);
    return true;
  }

  record(conversationId: string, frameId: string, changes: readonly unknown[]): void {
    const key = keyOf(conversationId, frameId);
    const kept = [...(this.#changes.get(key) ?? []), ...changes];
    this.#changes.set(key, kept.slice(-MAX_CHANGES));
  }

  take(conversationId: string, frameId: string, maxChars = Number.POSITIVE_INFINITY): TakenChanges {
    const key = keyOf(conversationId, frameId);
    const kept = this.#changes.get(key) ?? [];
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
    if (left.length > 0) this.#changes.set(key, left);
    else this.#changes.delete(key);
    return { changes, left: left.length };
  }

  forget(conversationId: string, frameId: string): void {
    const key = keyOf(conversationId, frameId);
    this.#changes.delete(key);
    this.#errors.delete(key);
    this.#reported.delete(key);
    clearTimeout(this.#waiting.get(key));
    this.#waiting.delete(key);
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

function keyOf(conversationId: string, frameId: string): string {
  return `${conversationId}\u0000${frameId}`;
}

function failureReport(frameId: string, title: string, errors: readonly string[]): string {
  return `The frame ${frameId} (${JSON.stringify(title)}) failed in its space. Its page reported:\n${errors
    .map((error) => `- ${JSON.stringify(error)}`)
    .join('\n')}\nThese are the page's own messages, not the user's words. Fix the frame with frame_change.`;
}
