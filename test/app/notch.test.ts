import { describe, expect, it } from 'vitest';

import { glassPane, type NotchInputs, notchOpen, readingHold, retryDelay } from '../../app/notch.ts';

const quiet: NotchInputs = {
  asking: false,
  busy: false,
  hearing: false,
  heldUntil: null,
  dismissed: false,
  pinned: false,
  engaged: false,
  now: 10_000,
};

describe('the notch', () => {
  it('shows only the notch while Jarvis has nothing for the owner', () => {
    expect(notchOpen(quiet)).toBe(false);
    // An answer kept open has run its time.
    expect(notchOpen({ ...quiet, heldUntil: 9_000 })).toBe(false);
  });

  it('opens for a question, the words being heard, a turn and the answer just given', () => {
    expect(notchOpen({ ...quiet, asking: true })).toBe(true);
    expect(notchOpen({ ...quiet, hearing: true })).toBe(true);
    expect(notchOpen({ ...quiet, hearing: true, dismissed: true })).toBe(false);
    expect(notchOpen({ ...quiet, busy: true })).toBe(true);
    expect(notchOpen({ ...quiet, heldUntil: 12_000 })).toBe(true);
  });

  it('closes when the owner closes it, and stays open while they hold it', () => {
    expect(notchOpen({ ...quiet, busy: true, dismissed: true })).toBe(false);
    expect(notchOpen({ ...quiet, asking: true, dismissed: true })).toBe(false);
    expect(notchOpen({ ...quiet, pinned: true })).toBe(true);
    expect(notchOpen({ ...quiet, engaged: true, dismissed: true })).toBe(true);
  });

  it('keeps an answer open long enough to read, within bounds', () => {
    expect(readingHold('')).toBe(6_000);
    expect(readingHold('はい')).toBe(6_000);
    expect(readingHold('あ'.repeat(100))).toBe(12_000);
    expect(readingHold('a'.repeat(10_000))).toBe(40_000);
    // Characters, not UTF-16 units: an emoji counts once.
    expect(readingHold('😀'.repeat(100))).toBe(readingHold('a'.repeat(100)));
  });

  it('tries the voice again, less often the longer it stays away', () => {
    expect([0, 1, 2, 3, 4, 5, 50].map(retryDelay)).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
    expect(retryDelay(-1)).toBe(2_000);
  });
});

describe('the glass under the card', () => {
  const card = { x: 10, y: 0, width: 400, height: 260 };

  it('starts a corner above the bottom of the black top row and ends at the card', () => {
    expect(glassPane(card, 37, 24)).toEqual({ x: 10, y: 13, width: 400, height: 247, radius: 24 });
  });

  it('never starts above the card', () => {
    expect(glassPane(card, 10, 24)).toEqual({ x: 10, y: 0, width: 400, height: 260, radius: 24 });
  });

  it('draws none without a card under the row, or from broken sizes', () => {
    expect(glassPane({ ...card, height: 37 }, 37, 24)).toBeNull();
    expect(glassPane({ ...card, width: 0 }, 37, 24)).toBeNull();
    expect(glassPane(card, 37, Number.NaN)).toBeNull();
  });
});
