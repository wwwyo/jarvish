import { randomUUID } from 'node:crypto';

import type { Language } from '../src/language.ts';
import type { Conversations } from './conversations.ts';

export type VoiceCall =
  { method: 'read'; language: Language } | { method: 'pick'; language: Language; engine?: string; voice?: string };

export interface VoiceNow {
  engine: string;
  voice: string | null;
  engines: { id: string; name: string; ready: boolean }[];
  voices: { id: string; name: string }[];
}

export type VoiceAnswer = { ok: true; result: VoiceNow } | { ok: false; message: string };

interface Pending {
  conversationId: string;
  settle(answer: VoiceAnswer): void;
}

export class VoiceBridge {
  readonly #conversations: Conversations;
  readonly #timeoutMs: number;
  readonly #pending = new Map<string, Pending>();

  constructor(conversations: Conversations, timeoutMs = 15_000) {
    this.#conversations = conversations;
    this.#timeoutMs = timeoutMs;
  }

  call(conversationId: string, call: VoiceCall): Promise<VoiceAnswer> {
    const callId = randomUUID();
    return new Promise<VoiceAnswer>((resolve) => {
      const timer = setTimeout(
        () => settle({ ok: false, message: 'The panel did not answer. Check that it is open.' }),
        this.#timeoutMs,
      );
      const settle = (answer: VoiceAnswer) => {
        if (!this.#pending.delete(callId)) return;
        clearTimeout(timer);
        resolve(answer);
      };
      this.#pending.set(callId, { conversationId, settle });
      const listening = this.#conversations.broadcast(conversationId, { type: 'voice-call', callId, ...call });
      if (listening === 0) settle({ ok: false, message: 'No screen is connected, so the voice cannot be reached.' });
    });
  }

  answer(conversationId: string, callId: string, answer: VoiceAnswer): boolean {
    const pending = this.#pending.get(callId);
    if (!pending || pending.conversationId !== conversationId) return false;
    pending.settle(answer);
    return true;
  }
}
