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
        () =>
          settle({ ok: false, message: 'パネルから返事がありませんでした。パネルが開いているか確かめてください。' }),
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
      if (listening === 0) settle({ ok: false, message: 'パネルが開いていないので、図に届きません。' });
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

  /** The changes since the last read, which are then forgotten. */
  take(conversationId: string, visualId: string): unknown[] {
    const key = keyOf(conversationId, visualId);
    const changes = this.#changes.get(key) ?? [];
    this.#changes.delete(key);
    return changes;
  }

  forget(conversationId: string, visualId: string): void {
    this.#changes.delete(keyOf(conversationId, visualId));
  }
}

function keyOf(conversationId: string, visualId: string): string {
  return `${conversationId}\u0000${visualId}`;
}
