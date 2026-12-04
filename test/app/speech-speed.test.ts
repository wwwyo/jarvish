import { afterEach, describe, expect, it, vi } from 'vitest';

import { keepSpeed, nearestSpeed, readSpeed, speedLabel, SPEEDS } from '../../app/speech-speed.ts';

describe('speech speed', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offers 1.2× where 1.25× was, between the slowest and twice as fast', () => {
    expect(SPEEDS).toContain(1.2);
    expect(SPEEDS).not.toContain(1.25);
    expect(SPEEDS[0]).toBe(0.75);
    expect(SPEEDS.at(-1)).toBe(2);
  });

  it('turns a kept speed into the nearest on offer', () => {
    expect(nearestSpeed(1.25)).toBe(1.2);
    expect(nearestSpeed(1.5)).toBe(1.5);
    expect(nearestSpeed(3)).toBe(2);
    expect(nearestSpeed(Number.NaN)).toBe(1);
    expect(nearestSpeed(0)).toBe(1);
  });

  it('reads as a video player writes it', () => {
    expect(speedLabel(1.2)).toBe('1.2×');
  });

  it('says whether the pick was kept where the panel reads it', () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    });
    expect(keepSpeed(1.5)).toBe(true);
    expect(readSpeed()).toBe(1.5);

    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('full');
      },
    });
    expect(keepSpeed(2)).toBe(false);
  });
});
