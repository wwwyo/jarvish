import type { StoredEvent } from './wrapper.ts';

export interface MuteParts {
  mute(): void;
}

export class MuteAfterReply {
  readonly #parts: MuteParts;
  #owed: { turnId: string | null; ended: boolean } | null = null;
  #speaking = false;

  constructor(parts: MuteParts) {
    this.#parts = parts;
  }

  owe(turnId: string | null): void {
    this.#owed = { turnId, ended: turnId === null };
    this.#check();
  }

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

  speaking(speaking: boolean): void {
    this.#speaking = speaking;
    this.#check();
  }

  cutIn(): void {
    this.#owed = null;
  }

  #check(): void {
    if (!this.#owed?.ended || this.#speaking) return;
    this.#owed = null;
    this.#parts.mute();
  }
}
