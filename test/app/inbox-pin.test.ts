import { describe, expect, it } from 'vitest';

import { closes, type InboxClose, keepPinned, readPinned } from '../../app/inbox-pin.ts';

const EVERY_CLOSE: InboxClose[] = ['asked', 'elsewhere', 'answered', 'emptied'];

function memoryStorage() {
  const kept = new Map<string, string>();
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
}

describe('the inbox pin', () => {
  it('closes the inbox for every reason while it is not pinned', () => {
    for (const why of EVERY_CLOSE) expect(closes(why, false)).toBe(true);
  });

  it('keeps a pinned inbox open when the owner turns to another app, answers the last question or it empties', () => {
    expect(closes('elsewhere', true)).toBe(false);
    expect(closes('answered', true)).toBe(false);
    expect(closes('emptied', true)).toBe(false);
  });

  it('still closes a pinned inbox when the owner closes it', () => {
    expect(closes('asked', true)).toBe(true);
  });

  it('is kept across a restart of the app', () => {
    const storage = memoryStorage();
    expect(readPinned(storage)).toBe(false);
    expect(keepPinned(true, storage)).toBe(true);
    expect(readPinned(storage)).toBe(true);
    expect(keepPinned(false, storage)).toBe(true);
    expect(readPinned(storage)).toBe(false);
  });

  it('reads as not pinned when there is no storage or it fails', () => {
    expect(readPinned(undefined)).toBe(false);
    expect(keepPinned(true, undefined)).toBe(false);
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
    expect(readPinned(broken)).toBe(false);
    expect(keepPinned(true, broken)).toBe(false);
  });
});
