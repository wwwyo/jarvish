import { randomUUID } from 'node:crypto';

import type { Conversations } from './conversations.ts';
import type { VisualMethod } from './events.ts';

export type VisualAnswer = { ok: true; result: unknown } | { ok: false; message: string };

const MAX_CHANGES = 50;
const MAX_ERRORS = 10;
const MAX_REPORTS = 3;
const ERROR_WAIT_MS = 1_500;

interface Pending {
  conversationId: string;
  settle(answer: VisualAnswer): void;
}

export class VisualBridge {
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

  failed(conversationId: string, visualId: string, errors: readonly string[]): void {
    const key = keyOf(conversationId, visualId);
    const kept = this.#errors.get(key) ?? [];
    this.#errors.set(key, [...kept, ...errors.filter((it) => !kept.includes(it))].slice(-MAX_ERRORS));
    if (this.#reported.has(key) || this.#waiting.has(key) || (this.#reports.get(key) ?? 0) >= MAX_REPORTS) return;
    this.#waiting.set(
      key,
      setTimeout(() => {
        this.#waiting.delete(key);
        const failures = this.#errors.get(key);
        const title = this.#conversations.visualTitle(conversationId, visualId);
        if (!failures || title === null) return;
        this.#reported.add(key);
        this.#reports.set(key, (this.#reports.get(key) ?? 0) + 1);
        void this.#conversations
          .report(
            conversationId,
            { visual: visualId },
            failureReport(visualId, title, failures),
            () => this.#errors.has(key) && this.#conversations.visualTitle(conversationId, visualId) !== null,
          )
          .catch(() => false);
      }, this.#errorWaitMs),
    );
  }

  errorsOf(conversationId: string, visualId: string): string[] {
    return this.#errors.get(keyOf(conversationId, visualId)) ?? [];
  }

  call(conversationId: string, visualId: string, method: VisualMethod, input: unknown): Promise<VisualAnswer> {
    const callId = randomUUID();
    return new Promise<VisualAnswer>((resolve) => {
      const timer = setTimeout(
        () => settle({ ok: false, message: 'The panel did not answer. Check that it is open.' }),
        this.#timeoutMs,
      );
      const settle = (answer: VisualAnswer) => {
        if (!this.#pending.delete(callId)) return;
        clearTimeout(timer);
        resolve(answer);
      };
      this.#pending.set(callId, { conversationId, settle });
      const listening = this.#conversations.broadcast(conversationId, {
        type: 'visual-call',
        callId,
        visualId,
        method,
        input,
      });
      if (listening === 0) settle({ ok: false, message: 'The panel is not open, so the visual cannot be reached.' });
    });
  }

  answer(conversationId: string, callId: string, answer: VisualAnswer): boolean {
    const pending = this.#pending.get(callId);
    if (!pending || pending.conversationId !== conversationId) return false;
    pending.settle(answer);
    return true;
  }

  record(conversationId: string, visualId: string, changes: readonly unknown[]): void {
    const key = keyOf(conversationId, visualId);
    const kept = [...(this.#changes.get(key) ?? []), ...changes];
    this.#changes.set(key, kept.slice(-MAX_CHANGES));
  }

  take(conversationId: string, visualId: string, maxChars = Number.POSITIVE_INFINITY): TakenChanges {
    const key = keyOf(conversationId, visualId);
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

  forget(conversationId: string, visualId: string): void {
    const key = keyOf(conversationId, visualId);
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
    note: 'These changes were too large, so their contents were left out. Read the current values with visual_read (components) or visual_query.',
  };
}

function keyOf(conversationId: string, visualId: string): string {
  return `${conversationId}\u0000${visualId}`;
}

function failureReport(visualId: string, title: string, errors: readonly string[]): string {
  return `The visual ${visualId} (${JSON.stringify(title)}) failed in its space. Its page reported:\n${errors
    .map((error) => `- ${JSON.stringify(error)}`)
    .join('\n')}\nThese are the page's own messages, not the user's words. Fix the visual with update_visual.`;
}
