import { describe, expect, it } from 'vitest';

import {
  closesAt,
  glassPane,
  type NotchInputs,
  notchOpen,
  QUIET_CLOSE_MS,
  retryDelay,
  signalOf,
} from '../../app/notch.ts';

const quiet: NotchInputs = {
  asking: false,
  busy: false,
  hearing: false,
  speaking: false,
  lastTalk: null,
  dismissed: false,
  pinned: false,
  engaged: false,
  now: 100_000,
};

describe('the notch', () => {
  it('shows only the notch while Jarvis has nothing for the owner', () => {
    expect(notchOpen(quiet)).toBe(false);
    // Nobody has spoken for a minute.
    expect(notchOpen({ ...quiet, lastTalk: 100_000 - QUIET_CLOSE_MS })).toBe(false);
    expect(notchOpen({ ...quiet, lastTalk: 10_000 })).toBe(false);
  });

  it('opens for a question, the words being heard, a turn, Jarvis speaking and the talk just had', () => {
    expect(notchOpen({ ...quiet, asking: true })).toBe(true);
    expect(notchOpen({ ...quiet, hearing: true })).toBe(true);
    expect(notchOpen({ ...quiet, hearing: true, dismissed: true })).toBe(false);
    expect(notchOpen({ ...quiet, busy: true })).toBe(true);
    expect(notchOpen({ ...quiet, speaking: true })).toBe(true);
    expect(notchOpen({ ...quiet, speaking: true, dismissed: true })).toBe(false);
    expect(notchOpen({ ...quiet, lastTalk: 99_000 })).toBe(true);
  });

  it('closes when the owner closes it, and stays open while they hold it', () => {
    expect(notchOpen({ ...quiet, busy: true, dismissed: true })).toBe(false);
    expect(notchOpen({ ...quiet, asking: true, dismissed: true })).toBe(false);
    expect(notchOpen({ ...quiet, pinned: true })).toBe(true);
    expect(notchOpen({ ...quiet, engaged: true, dismissed: true })).toBe(true);
  });

  it('closes about a minute after anyone last spoke, counting again from each time someone speaks', () => {
    expect(QUIET_CLOSE_MS).toBe(60_000);
    expect(closesAt(null)).toBeNull();
    expect(closesAt(5_000)).toBe(65_000);
    const talked = 40_000;
    expect(notchOpen({ ...quiet, lastTalk: talked, now: talked + 59_000 })).toBe(true);
    expect(notchOpen({ ...quiet, lastTalk: talked, now: talked + 60_000 })).toBe(false);
    // Someone spoke again at 90 s: open for another minute from there.
    expect(notchOpen({ ...quiet, lastTalk: 90_000, now: talked + 60_000 })).toBe(true);
    // A long answer read aloud keeps it open however long it takes.
    expect(notchOpen({ ...quiet, lastTalk: talked, speaking: true, now: talked + 300_000 })).toBe(true);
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

describe('the signal, which says every state by its motion alone', () => {
  const base = { connected: true, orb: 'idle', voice: 'on', muted: false, hearing: false } as const;

  it('puts what Jarvis is doing before what the voice is doing', () => {
    expect(signalOf({ ...base, connected: false })).toBe('offline');
    expect(signalOf({ ...base, orb: 'waiting', hearing: true })).toBe('waiting');
    expect(signalOf({ ...base, orb: 'thinking', voice: 'away' })).toBe('thinking');
    expect(signalOf({ ...base, orb: 'working' })).toBe('working');
    expect(signalOf({ ...base, orb: 'answering', muted: true })).toBe('answering');
  });

  it('shows the voice while Jarvis does nothing', () => {
    expect(signalOf(base)).toBe('listening');
    expect(signalOf({ ...base, hearing: true })).toBe('hearing');
    expect(signalOf({ ...base, muted: true })).toBe('muted');
    expect(signalOf({ ...base, voice: 'muted' })).toBe('muted');
    expect(signalOf({ ...base, voice: 'joining' })).toBe('starting');
    expect(signalOf({ ...base, voice: 'preparing' })).toBe('starting');
    for (const voice of ['away', 'denied', 'unsupported'] as const) expect(signalOf({ ...base, voice })).toBe('deaf');
  });

  it('stands still for a moment once the owner has finished, before Jarvis thinks', () => {
    expect(signalOf({ ...base, heard: true })).toBe('heard');
    expect(signalOf({ ...base, heard: true, orb: 'thinking' })).toBe('heard');
    expect(signalOf({ ...base, heard: true, orb: 'working' })).toBe('heard');
    // Jarvis already speaking, or waiting on the owner, shows at once.
    expect(signalOf({ ...base, heard: true, orb: 'answering' })).toBe('answering');
    expect(signalOf({ ...base, heard: true, orb: 'waiting' })).toBe('waiting');
    expect(signalOf({ ...base, heard: true, connected: false })).toBe('offline');
  });
});
