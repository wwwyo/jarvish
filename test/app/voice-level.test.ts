import { describe, expect, it } from 'vitest';

import { audible, jarvisBar, loudness, ownerBar, pick, pieceLoudness, smooth } from '../../app/voice-level.ts';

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

  it("spreads Jarvis's ordinary voice over most of the height", () => {
    // A sentence read aloud sits around -20 dB; the pauses between words fall far below.
    expect(loudness(speakerAt(-20))).toBeGreaterThan(0.75);
    expect(loudness(speakerAt(-30))).toBeGreaterThan(0.45);
    expect(loudness(speakerAt(-60))).toBe(0);
  });
});

/** One analyser frame of Jarvis's voice at `decibels` below full scale (root mean square), as bytes around 128. */
function speakerAt(decibels: number): Uint8Array {
  const amplitude = 10 ** (decibels / 20) * Math.SQRT2;
  return Uint8Array.from({ length: 512 }, (_, i) => Math.round(128 + 128 * amplitude * Math.sin(i / 5)));
}

describe('pick', () => {
  const levels = { owner: 0.2, jarvis: 0.6 };

  it('follows the voice it is set to', () => {
    expect(pick(levels, 'owner')).toBe(0.2);
    expect(pick(levels, 'jarvis')).toBe(0.6);
    expect(pick(levels, 'both')).toBe(0.6);
  });
});

/** A piece of 2048 samples at `decibels` below full scale (root mean square). */
function voiceAt(decibels: number): Float32Array {
  const amplitude = 10 ** (decibels / 20) * Math.SQRT2;
  return Float32Array.from({ length: 2048 }, (_, i) => amplitude * Math.sin(i / 7));
}

describe('pieceLoudness', () => {
  it('is 0 for silence, for no samples and for what is not a number', () => {
    expect(pieceLoudness(new Float32Array(2048))).toBe(0);
    expect(pieceLoudness(new Float32Array(0))).toBe(0);
    expect(pieceLoudness(Float32Array.of(Number.NaN, 0.1))).toBe(0);
  });

  it('rises with the voice and stops at 1', () => {
    expect(pieceLoudness(voiceAt(-40))).toBeGreaterThan(pieceLoudness(voiceAt(-50)));
    expect(pieceLoudness(voiceAt(-30))).toBeGreaterThan(pieceLoudness(voiceAt(-40)));
    expect(pieceLoudness(voiceAt(-6))).toBe(1);
    expect(pieceLoudness(voiceAt(-70))).toBe(0);
  });

  it('spreads an ordinary voice after echo cancelling over most of the height', () => {
    expect(pieceLoudness(voiceAt(-30))).toBeGreaterThan(0.6);
    expect(pieceLoudness(voiceAt(-40))).toBeGreaterThan(0.35);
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

describe('smooth', () => {
  it('rises at once and falls back slowly', () => {
    expect(smooth(0.1, 0.8)).toBe(0.8);
    const falling = smooth(0.8, 0);
    expect(falling).toBeLessThan(0.8);
    expect(falling).toBeGreaterThan(0.5);
  });
});

/** How tall the middle bar stands for a level (styles.css, .notch-bar: its weight is 1, its rest 0.18). */
const middleBar = (level: number) => Math.max(0.18, level * 1.4);

describe('audible', () => {
  const owner = (decibels: number) => ({ owner: pieceLoudness(voiceAt(decibels)), jarvis: 0 });

  it('keeps the bars still for the sound of the room', () => {
    expect(audible({ owner: 0, jarvis: 0 }, false, 'both')).toBe(0);
    expect(audible(owner(-45), false, 'both')).toBe(0);
    expect(audible({ owner: Number.NaN, jarvis: Number.NaN }, true, 'both')).toBe(0);
    expect(audible({ owner: 0, jarvis: 0.1 }, false, 'both')).toBe(0);
  });

  it('stands the middle bar well above its rest for an ordinary voice the listener hears speaking', () => {
    expect(middleBar(audible(owner(-30), true, 'both'))).toBeGreaterThan(0.7);
    expect(middleBar(audible(owner(-40), true, 'both'))).toBeGreaterThan(0.35);
  });

  it("keeps the bars still for the room between the owner's words", () => {
    expect(audible(owner(-50), true, 'both')).toBe(0);
    expect(audible(owner(-47), true, 'both')).toBe(0);
  });

  it('moves them for a loud voice before the listener says it hears speaking', () => {
    expect(audible(owner(-25), false, 'both')).toBeGreaterThan(0);
  });

  it("moves them for Jarvis's voice, and follows the louder voice", () => {
    expect(audible({ owner: 0, jarvis: 0.6 }, false, 'both')).toBeGreaterThan(0);
    expect(audible({ owner: 0, jarvis: 1 }, false, 'both')).toBe(1);
    expect(audible({ owner: 0, jarvis: 0.5 }, false, 'both')).toBeLessThan(
      audible({ owner: 0, jarvis: 0.8 }, false, 'both'),
    );
    expect(audible({ owner: 0, jarvis: 0.6 }, false, 'owner')).toBe(0);
    expect(audible(owner(-30), true, 'jarvis')).toBe(0);
  });
});

describe('ownerBar', () => {
  it('stands at rest while the owner is quiet', () => {
    for (const time of [0, 400, 1_234]) expect(ownerBar(0, 2, time)).toBe(0);
    expect(ownerBar(Number.NaN, 2, 100)).toBe(0);
  });

  it('shakes each bar on its own with the owner voice, taller than the level itself', () => {
    const heights = (time: number) => [0, 1, 2, 3, 4].map((index) => ownerBar(0.5, index, time));
    const now = heights(1_000);
    // The bars do not move as one block.
    expect(new Set(now.map((height) => height.toFixed(2))).size).toBeGreaterThan(2);
    // Over a second each bar jumps a long way, and a loud enough voice reaches the top.
    const over = Array.from({ length: 60 }, (_, frame) => heights(frame * 16));
    for (let index = 0; index < 5; index++) {
      const one = over.map((row) => row[index] ?? 0);
      expect(Math.max(...one) - Math.min(...one)).toBeGreaterThan(0.3);
    }
    expect(Math.max(...Array.from({ length: 60 }, (_, frame) => ownerBar(0.8, 2, frame * 16)))).toBe(1);
    for (const row of over) for (const height of row) expect(height).toBeGreaterThanOrEqual(0);
  });

  it("stands the owner's bars tall for an ordinary voice, and never sinks them to rest mid-word", () => {
    const mean = (decibels: number) => {
      const level = audible({ owner: pieceLoudness(voiceAt(decibels)), jarvis: 0 }, true, 'both');
      const heights = Array.from({ length: 120 }, (_, frame) => ownerBar(level, 2, frame * 16));
      return { mean: heights.reduce((sum, height) => sum + height, 0) / heights.length, low: Math.min(...heights) };
    };
    expect(mean(-40).mean).toBeGreaterThan(0.5);
    expect(mean(-35).mean).toBeGreaterThan(0.75);
    expect(mean(-30).mean).toBeGreaterThan(0.85);
    expect(mean(-40).low).toBeGreaterThan(0.25);
  });
});

describe('jarvisBar', () => {
  it('stands at rest while Jarvis is quiet', () => {
    for (const time of [0, 400, 1_234]) expect(jarvisBar(0, 2, time)).toBe(0);
    expect(jarvisBar(Number.NaN, 2, 100)).toBe(0);
  });

  it("stands the bars tall for Jarvis's ordinary voice, and moves them a long way", () => {
    const level = audible({ owner: 0, jarvis: loudness(speakerAt(-20)) }, false, 'both');
    const over = Array.from({ length: 120 }, (_, frame) =>
      [0, 1, 2, 3, 4].map((index) => jarvisBar(level, index, frame * 16)),
    );
    for (let index = 0; index < 5; index++) {
      const one = over.map((row) => row[index] ?? 0);
      const mean = one.reduce((sum, height) => sum + height, 0) / one.length;
      expect(mean).toBeGreaterThan(0.7);
      expect(Math.min(...one)).toBeGreaterThan(0.35);
    }
    // A quieter sentence still moves them well: a bar swings across a good part of its height.
    const soft = audible({ owner: 0, jarvis: loudness(speakerAt(-28)) }, false, 'both');
    const middle = Array.from({ length: 120 }, (_, frame) => jarvisBar(soft, 2, frame * 16));
    expect(Math.max(...middle) - Math.min(...middle)).toBeGreaterThan(0.25);
  });

  it('runs through the row as a wave, not as one block', () => {
    const now = [0, 1, 2, 3, 4].map((index) => jarvisBar(0.4, index, 1_000));
    expect(new Set(now.map((height) => height.toFixed(2))).size).toBeGreaterThan(2);
  });
});
