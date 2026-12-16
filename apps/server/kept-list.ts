import type { z } from 'zod';

import type { SettingStore } from './setup.ts';

export class KeptList<T> {
  readonly #store: SettingStore;
  readonly #key: string;
  readonly #item: z.ZodType<T>;
  readonly #max: number;
  readonly #whenFull: 'refuse' | 'drop-oldest';

  constructor(
    store: SettingStore,
    key: string,
    item: z.ZodType<T>,
    max: number,
    whenFull: 'refuse' | 'drop-oldest' = 'refuse',
  ) {
    this.#store = store;
    this.#key = key;
    this.#item = item;
    this.#max = max;
    this.#whenFull = whenFull;
  }

  items(): T[] {
    const kept = this.#store.setting(this.#key);
    if (!kept) return [];
    try {
      const parsed: unknown = JSON.parse(kept);
      if (!Array.isArray(parsed)) return [];
      return parsed.flatMap((each) => {
        const item = this.#item.safeParse(each);
        return item.success ? [item.data] : [];
      });
    } catch {
      return [];
    }
  }

  has(item: T): boolean {
    const key = this.#keyOf(item);
    return key !== null && this.items().some((each) => this.#keyOf(each) === key);
  }

  add(item: T): 'added' | 'already' | 'full' | 'invalid' {
    const parsed = this.#item.safeParse(item);
    if (!parsed.success) return 'invalid';
    const items = this.items();
    const key = JSON.stringify(parsed.data);
    if (items.some((each) => this.#keyOf(each) === key)) return 'already';
    if (items.length >= this.#max && this.#whenFull === 'refuse') return 'full';
    this.#store.setSetting(this.#key, JSON.stringify([...items, parsed.data].slice(-this.#max)));
    return 'added';
  }

  remove(item: T): boolean {
    const key = this.#keyOf(item);
    const items = this.items();
    const rest = items.filter((each) => this.#keyOf(each) !== key);
    if (key === null || rest.length === items.length) return false;
    this.#store.setSetting(this.#key, JSON.stringify(rest));
    return true;
  }

  #keyOf(item: T): string | null {
    const parsed = this.#item.safeParse(item);
    return parsed.success ? JSON.stringify(parsed.data) : null;
  }
}
