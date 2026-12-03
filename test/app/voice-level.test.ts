import { describe, expect, it } from 'vitest';

import { audible, loudness, pick, pieceLoudness, smooth } from '../../app/voice-level.ts';

describe('loudness', () => {
  it('is 0 for silence and for no samples', () => {
    expect(loudness(new Uint8Array(512).fill(128))).toBe(0);
    expect(loudness(new Uint8Array(0))).toBe(0);
  });

  it('rises with the sound and stops at 1', () => {
    const quiet = Uint8Array.from({ length: 512 }, (_, i) => (i % 2 ? 132 : 124));
    const loud = Uint8Array.from({ length: 512 }, (_, i) => (i % 2 ? 160 : 96));
    const full = Uint8Array.from({ length: 512 }, (_, i) => (i % 2 ? 255 : 0));
    expect(loudness(quiet)).toBeGreaterThan(0);
    expect(loudness(loud)).toBeGreaterThan(loudness(quiet));
    expect(loudness(full)).toBe(1);
  });
});

describe('pick', () => {
  const levels = { owner: 0.2, jarvis: 0.6 };

  it('follows the voice it is set to', () => {
    expect(pick(levels, 'owner')).toBe(0.2);
    expect(pick(levels, 'jarvis')).toBe(0.6);
    expect(pick(levels, 'both')).toBe(0.6);
  });
});

describe('pieceLoudness', () => {
  it('is 0 for silence and rises with the voice, on the same scale as loudness', () => {
    expect(pieceLoudness(new Float32Array(2048))).toBe(0);
    expect(pieceLoudness(new Float32Array(0))).toBe(0);
    const wave = (amplitude: number) => Float32Array.from({ length: 2048 }, (_, i) => amplitude * Math.sin(i / 7));
    expect(pieceLoudness(wave(0.05))).toBeGreaterThan(0);
    expect(pieceLoudness(wave(0.2))).toBeGreaterThan(pieceLoudness(wave(0.05)));
    expect(pieceLoudness(wave(1))).toBe(1);
    const bytes = Uint8Array.from(wave(0.05), (sample) => Math.round(128 + sample * 128));
    expect(pieceLoudness(wave(0.05))).toBeCloseTo(loudness(bytes), 1);
  });

  it('a voice heard once the listener hears speaking moves the bars', () => {
    const wave = Float32Array.from({ length: 2048 }, (_, i) => 0.05 * Math.sin(i / 7));
    expect(audible(pieceLoudness(wave), true)).toBeGreaterThan(0);
  });
});

describe('smooth', () => {
  it('rises at once and falls back slowly', () => {
    expect(smooth(0.1, 0.8)).toBe(0.8);
    const falling = smooth(0.8, 0);
    expect(falling).toBeLessThan(0.8);
    expect(falling).toBeGreaterThan(0.5);
  });
});

describe('audible', () => {
  it('keeps the bars still for the sound of the room', () => {
    expect(audible(0, false)).toBe(0);
    expect(audible(0.1, false)).toBe(0);
    expect(audible(Number.NaN, true)).toBe(0);
  });

  it('moves them for a voice, and for a softer one while the owner is heard speaking', () => {
    expect(audible(0.6, false)).toBeGreaterThan(0);
    expect(audible(0.1, true)).toBeGreaterThan(0);
    expect(audible(1, false)).toBe(1);
    expect(audible(0.5, false)).toBeLessThan(audible(0.8, false));
  });
});
