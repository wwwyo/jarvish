import type { StoredEvent } from './wrapper.ts';

export interface MuteParts {
  mute(): void;
}

export class MuteAfterReply {
  readonly #parts: MuteParts;
  #owed: string | null = null;

  constructor(parts: MuteParts) {
    this.#parts = parts;
  }

  owe(turnId: string | null): void {
    this.#owed = turnId;
    if (turnId === null) this.#parts.mute();
  }

  event(event: StoredEvent): void {
    if (event.type !== 'turn-end' || this.#owed === null || this.#owed !== event.turnId) return;
    this.#owed = null;
    if (event.reason === 'completed') this.#parts.mute();
  }
}
