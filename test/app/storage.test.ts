import { describe, expect, it } from 'vitest';

import { store, stored } from '../../app/storage.ts';

function memory() {
  const kept = new Map<string, string>();
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
}

describe("the app's one place for what it keeps in the webview's storage", () => {
  it('keeps, reads and forgets a value', () => {
    const storage = memory();
    expect(stored('jarvis-muted', storage)).toBeNull();
    expect(store('jarvis-muted', 'yes', storage)).toBe(true);
    expect(stored('jarvis-muted', storage)).toBe('yes');
    expect(store('jarvis-muted', null, storage)).toBe(true);
    expect(stored('jarvis-muted', storage)).toBeNull();
  });

  it('reads nothing and keeps nothing when the storage fails', () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(stored('jarvis.language', broken)).toBeNull();
    expect(store('jarvis.language', 'ja', broken)).toBe(false);
  });
});
