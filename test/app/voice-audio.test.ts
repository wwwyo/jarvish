import { describe, expect, it } from 'vitest';

import { LISTEN_RATE, PIECE, Pieces, Resampler } from '../../app/voice-audio.ts';

describe('the microphone on its way to the listener', () => {
  it('brings 48 kHz down to 16 kHz across pieces', () => {
    const down = new Resampler(48_000);
    const ramp = Float32Array.from({ length: 128 }, (_, i) => i);
    const first = down.push(ramp);
    const second = down.push(ramp);
    expect(first.length + second.length).toBe(Math.floor((128 * 2) / 3));
    expect(first[0]).toBeCloseTo(1);
    expect(first[1]).toBeCloseTo(4);
  });

  it('keeps the listener’s own rate as it is', () => {
    const samples = new Float32Array([0.1, 0.2]);
    expect(new Resampler(LISTEN_RATE).push(samples)).toBe(samples);
  });

  it('keeps the count right for a rate that does not divide evenly', () => {
    const down = new Resampler(44_100);
    let total = 0;
    for (let i = 0; i < 100; i += 1) total += down.push(new Float32Array(441)).length;
    expect(Math.abs(total - 16_000)).toBeLessThanOrEqual(1);
  });

  it('brings 8 kHz up to 16 kHz across pieces', () => {
    const up = new Resampler(8_000);
    const first = up.push(new Float32Array([0, 2, 4]));
    const second = up.push(new Float32Array([6, 8]));
    expect([...first, ...second]).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    let total = 0;
    for (let i = 0; i < 100; i += 1) total += up.push(new Float32Array(80)).length;
    expect(Math.abs(total - 16_000)).toBeLessThanOrEqual(1);
  });

  it('sends full pieces only', () => {
    const sent: Float32Array[] = [];
    const pieces = new Pieces((piece) => sent.push(piece));
    pieces.push(new Float32Array(PIECE - 1).fill(1));
    expect(sent).toHaveLength(0);
    pieces.push(new Float32Array(PIECE + 5).fill(2));
    expect(sent).toHaveLength(2);
    expect(sent[0]?.[PIECE - 1]).toBe(2);
    expect(sent[1]?.[0]).toBe(2);
  });
});
