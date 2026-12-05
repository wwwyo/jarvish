// Muting the microphone because the owner asked Jarvis to (microphone_mute), kept apart from the audio so it runs in
// tests. The mute is the same as the microphone button's, and it waits until Jarvis has said its reply: muting lets
// the voice go, which would cut the reply off. So it comes once the turn that asked for it has ended and nothing is
// read aloud any more. When the owner cuts in, or the turn fails or is stopped, it is dropped: they are talking again.
import type { StoredEvent } from './wrapper.ts';

export interface MuteParts {
  /** Mutes the microphone, as its button does. */
  mute(): void;
}

export class MuteAfterReply {
  readonly #parts: MuteParts;
  /** The turn whose end mutes, once its reply has been read; null when none is owed. */
  #owed: { turnId: string | null; ended: boolean } | null = null;
  /** Jarvis is reading aloud now. */
  #speaking = false;

  constructor(parts: MuteParts) {
    this.#parts = parts;
  }

  /** Jarvis was asked to mute in the turn `turnId` (null: no turn runs, so once nothing is read aloud). */
  owe(turnId: string | null): void {
    this.#owed = { turnId, ended: turnId === null };
    this.#check();
  }

  /** Each stored event of the conversation, in order. */
  event(event: StoredEvent): void {
    const owed = this.#owed;
    if (event.type !== 'turn-end' || owed === null || owed.turnId !== event.turnId) return;
    if (event.reason !== 'completed') {
      this.#owed = null;
      return;
    }
    owed.ended = true;
    this.#check();
  }

  /** Whether Jarvis reads aloud now. Told at once, before the panel's state shows it. */
  speaking(speaking: boolean): void {
    this.#speaking = speaking;
    this.#check();
  }

  /** The owner cut in on Jarvis: they are talking again, so the mute they asked for is dropped. */
  cutIn(): void {
    this.#owed = null;
  }

  #check(): void {
    if (!this.#owed?.ended || this.#speaking) return;
    this.#owed = null;
    this.#parts.mute();
  }
}
