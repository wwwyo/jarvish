import { type HeldKey, isHeldKey, MAX_HELD_KEYS } from '@meow/shared/dictation-key.ts';

export type Recorded = { keys: HeldKey[] } | 'cancel' | 'notModifier' | 'tooMany' | null;

export class KeyRecorder {
  readonly #down = new Set<string>();
  #keys: HeldKey[] = [];

  down(code: string): Recorded {
    if (code === 'Escape') return this.#end('cancel');
    if (!isHeldKey(code)) return this.#end('notModifier');
    this.#down.add(code);
    if (!this.#keys.includes(code)) this.#keys.push(code);
    return this.#keys.length > MAX_HELD_KEYS ? this.#end('tooMany') : null;
  }

  up(code: string): Recorded {
    this.#down.delete(code);
    if (this.#down.size > 0 || this.#keys.length === 0) return null;
    return this.#end({ keys: this.#keys });
  }

  #end(recorded: Exclude<Recorded, null>): Recorded {
    this.#down.clear();
    this.#keys = [];
    return recorded;
  }
}
