import { describe, expect, it } from 'vitest';

import {
  CHIME_NOTES,
  CHIME_PEAK,
  MUTE_NOTES,
  MUTE_PEAK,
  REACT_NOTES,
  REACT_PEAK,
  UNMUTE_NOTES,
} from '../../app/chime.ts';

describe('mute tones', () => {
  it('falls for mute and rises for unmute, on the same two notes', () => {
    const pitches = (notes: typeof MUTE_NOTES) => [...notes].sort((a, b) => a.at - b.at).map((note) => note.hz);
    const down = pitches(MUTE_NOTES);
    const up = pitches(UNMUTE_NOTES);
    expect(down[0]).toBeGreaterThan(down[1]!);
    expect(up[0]).toBeLessThan(up[1]!);
    expect([...down].sort()).toEqual([...up].sort());
  });

  it('stays quieter than the chime of a question', () => {
    expect(MUTE_PEAK).toBeLessThan(CHIME_PEAK);
  });
});

describe('the tap for a reaction', () => {
  it("is one tap above the question's chime, and quieter than it", () => {
    expect(new Set(REACT_NOTES.map((note) => note.at))).toEqual(new Set([0]));
    expect(REACT_NOTES[0]!.hz).toBeGreaterThan(CHIME_NOTES[0]!.hz);
    expect(REACT_PEAK).toBeLessThan(CHIME_PEAK);
  });
});
