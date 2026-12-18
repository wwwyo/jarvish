import { describe, expect, it } from 'vitest';

import {
  closes,
  type EdgeClose,
  type EdgeEvent,
  type EdgeState,
  edgeState,
  firstEdgeState,
  keepPinned,
  readPinned,
} from '../app/edge-state.ts';

const EVERY_CLOSE: EdgeClose[] = ['asked', 'elsewhere', 'answered', 'emptied'];

function memoryStorage() {
  const kept = new Map<string, string>();
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
}

describe('the right edge pin', () => {
  it('closes the right edge for every reason while it is not pinned', () => {
    for (const why of EVERY_CLOSE) expect(closes(why, false)).toBe(true);
  });

  it('keeps the pinned right edge open when the owner turns to another app or answers the last question', () => {
    expect(closes('elsewhere', true)).toBe(false);
    expect(closes('answered', true)).toBe(false);
  });

  it('still closes the pinned right edge when the owner closes it or nothing is left to show', () => {
    expect(closes('asked', true)).toBe(true);
    expect(closes('emptied', true)).toBe(true);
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

function after(state: EdgeState, ...events: EdgeEvent[]): EdgeState {
  return events.reduce(edgeState, state);
}

const ACTION = { kind: 'action', id: 'a1' } as const;
const PAST = { kind: 'past', id: 'p1' } as const;

describe('the edge state', () => {
  it('starts closed and keeps the pin it was given', () => {
    expect(firstEdgeState(true)).toEqual({ panel: { open: false }, pinned: true });
  });

  it('opens with nothing beside it', () => {
    expect(after(firstEdgeState(false), { type: 'open' }).panel).toEqual({ open: true, card: null });
  });

  it('opens on a new question with that question beside it', () => {
    expect(after(firstEdgeState(false), { type: 'asked', id: 'a1' }).panel).toEqual({ open: true, card: ACTION });
  });

  it('closes when the pin lets it, and forgets the card', () => {
    const open = after(firstEdgeState(false), { type: 'asked', id: 'a1' });
    expect(after(open, { type: 'close', why: 'elsewhere' }).panel).toEqual({ open: false });
    const pinned = after(firstEdgeState(true), { type: 'asked', id: 'a1' });
    expect(after(pinned, { type: 'close', why: 'elsewhere' }).panel).toEqual({ open: true, card: ACTION });
    expect(after(pinned, { type: 'close', why: 'asked' }).panel).toEqual({ open: false });
  });

  it('picks a card, and picking it again puts it away', () => {
    const open = after(firstEdgeState(false), { type: 'open' });
    expect(after(open, { type: 'pick', card: PAST }).panel).toEqual({ open: true, card: PAST });
    expect(after(open, { type: 'pick', card: PAST }, { type: 'pick', card: PAST }).panel).toEqual({
      open: true,
      card: null,
    });
    expect(after(open, { type: 'pick', card: PAST }, { type: 'unpick' }).panel).toEqual({ open: true, card: null });
  });

  it('moves to the next question once the shown one is answered', () => {
    const open = after(firstEdgeState(false), { type: 'asked', id: 'a1' });
    expect(after(open, { type: 'answered', waiting: ['a2'] }).panel).toEqual({
      open: true,
      card: { kind: 'action', id: 'a2' },
    });
  });

  it('shows no card while closed', () => {
    const closed = firstEdgeState(false);
    for (const event of [
      { type: 'pick', card: PAST },
      { type: 'unpick' },
      { type: 'answered', waiting: ['a2'] },
      { type: 'close', why: 'asked' },
    ] satisfies EdgeEvent[])
      expect(after(closed, event)).toBe(closed);
  });

  it('turns the pin on and off without touching the panel', () => {
    const open = after(firstEdgeState(false), { type: 'asked', id: 'a1' });
    const pinned = after(open, { type: 'pin' });
    expect(pinned).toEqual({ panel: open.panel, pinned: true });
    expect(after(pinned, { type: 'pin' }).pinned).toBe(false);
  });
});
