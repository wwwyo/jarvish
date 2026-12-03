import { describe, expect, it } from 'vitest';
import { Downsampler, LISTEN_RATE, PIECE, Pieces } from '../../app/voice-audio.ts';

describe('the microphone on its way to the listener', () => {
  it('brings 48 kHz down to 16 kHz across pieces', () => {
    const down = new Downsampler(48_000);
    const ramp = Float32Array.from({ length: 128 }, (_, i) => i);
    const first = down.push(ramp);
    const second = down.push(ramp);
    expect(first.length + second.length).toBe(Math.floor((128 * 2) / 3));
    expect(first[0]).toBeCloseTo(1);
    expect(first[1]).toBeCloseTo(4);
  });

  it('keeps the rate it is given when it is not above the listener’s', () => {
    const samples = new Float32Array([0.1, 0.2]);
    expect(new Downsampler(LISTEN_RATE).push(samples)).toBe(samples);
  });

  it('keeps the count right for a rate that does not divide evenly', () => {
    const down = new Downsampler(44_100);
    let total = 0;
    for (let i = 0; i < 100; i += 1) total += down.push(new Float32Array(441)).length;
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
