// The line from Jarvis to the visuals it drew. A visual runs in a sandboxed frame of the app, where UI SDK's
// agent (createAgent) knows its components; the wrapper cannot reach the frame, so a call goes out to the app
// as a live event, the app hands it to the frame, and the answer comes back over the app's POST. What the
// owner changes in a visual (a slider, a choice) comes back the same way and waits here for Jarvis to read.
import { randomUUID } from 'node:crypto';

import type { Conversations } from './conversations.ts';
import type { VisualMethod } from './events.ts';

export type VisualAnswer = { ok: true; result: unknown } | { ok: false; message: string };

/** The owner's changes kept per visual until Jarvis reads them; older ones fall off. */
const MAX_CHANGES = 50;

interface Pending {
  conversationId: string;
  settle(answer: VisualAnswer): void;
}

export class VisualBridge {
  readonly #conversations: Conversations;
  readonly #timeoutMs: number;
  readonly #pending = new Map<string, Pending>();
  readonly #changes = new Map<string, unknown[]>();

  constructor(conversations: Conversations, timeoutMs = 15_000) {
    this.#conversations = conversations;
    this.#timeoutMs = timeoutMs;
  }

  /** Asks the app showing the visual to run one of the agent's methods in its frame. */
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

  /** The app's answer to a call. False when no such call waits in this conversation (late, or made up). */
  answer(conversationId: string, callId: string, answer: VisualAnswer): boolean {
    const pending = this.#pending.get(callId);
    if (!pending || pending.conversationId !== conversationId) return false;
    pending.settle(answer);
    return true;
  }

  /** Changes the owner made in a visual, kept for Jarvis's next read. */
  record(conversationId: string, visualId: string, changes: readonly unknown[]): void {
    const key = keyOf(conversationId, visualId);
    const kept = [...(this.#changes.get(key) ?? []), ...changes];
    this.#changes.set(key, kept.slice(-MAX_CHANGES));
  }

  /**
   * The oldest changes since the last read that fit in `maxChars` of JSON, which are then forgotten. Those that do
   * not fit stay for the next read, so a reply cut for length never loses a change Jarvis was not shown. A single
   * change too large to ever fit is handed over as a note naming its part, so it cannot block the ones behind
   * it; the part's value now is still there to read from the visual itself.
   */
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
    this.#changes.delete(keyOf(conversationId, visualId));
  }
}

export interface TakenChanges {
  changes: unknown[];
  /** How many changes stay for the next read. */
  left: number;
}

/** What stands for a change too large to hand over: which part it was in, and where its value can be read. */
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
