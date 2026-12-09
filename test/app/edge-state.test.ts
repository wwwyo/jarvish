import { describe, expect, it } from 'vitest';

import { CLOSED_EDGE, type EdgeEvent, type EdgePanel, edgeState } from '../../app/edge-state.ts';

function after(panel: EdgePanel, ...events: EdgeEvent[]): EdgePanel {
  return events.reduce(edgeState, panel);
}

const ACTION = { kind: 'action', id: 'a1' } as const;
const PAST = { kind: 'past', id: 'p1' } as const;

describe('the edge state', () => {
  it('opens with nothing beside it', () => {
    expect(after(CLOSED_EDGE, { type: 'open' })).toEqual({ open: true, card: null });
  });

  it('opens on a new question with that question beside it', () => {
    expect(after(CLOSED_EDGE, { type: 'asked', id: 'a1' })).toEqual({ open: true, card: ACTION });
  });

  it('closes and forgets the card', () => {
    const open = after(CLOSED_EDGE, { type: 'asked', id: 'a1' });
    expect(after(open, { type: 'close' })).toEqual({ open: false });
  });

  it('picks a card, and picking it again puts it away', () => {
    const open = after(CLOSED_EDGE, { type: 'open' });
    expect(after(open, { type: 'pick', card: PAST })).toEqual({ open: true, card: PAST });
    expect(after(open, { type: 'pick', card: PAST }, { type: 'pick', card: PAST })).toEqual({ open: true, card: null });
    expect(after(open, { type: 'pick', card: PAST }, { type: 'unpick' })).toEqual({ open: true, card: null });
  });

  it('moves to the next question once the shown one is answered', () => {
    const open = after(CLOSED_EDGE, { type: 'asked', id: 'a1' });
    expect(after(open, { type: 'answered', waiting: ['a2'] })).toEqual({
      open: true,
      card: { kind: 'action', id: 'a2' },
    });
  });

  it('shows no card while closed', () => {
    for (const event of [
      { type: 'pick', card: PAST },
      { type: 'unpick' },
      { type: 'answered', waiting: ['a2'] },
      { type: 'close' },
    ] satisfies EdgeEvent[])
      expect(after(CLOSED_EDGE, event)).toBe(CLOSED_EDGE);
  });
});
