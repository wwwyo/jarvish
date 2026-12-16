import type { EdgeCard } from '@meow/shared/edge-card.ts';

import { afterAnswered, pickCard } from './action-stack.ts';
import { browserStorage, store, stored } from './storage.ts';

export type InboxClose = 'asked' | 'elsewhere' | 'answered' | 'emptied';

const HELD_BY_PIN: Record<InboxClose, boolean> = {
  asked: false,
  elsewhere: true,
  answered: true,
  emptied: false,
};

export function closes(why: InboxClose, pinned: boolean): boolean {
  return !(pinned && HELD_BY_PIN[why]);
}

export function readPinned(storage: Pick<Storage, 'getItem'> | undefined = browserStorage()): boolean {
  return stored('jarvis-inbox-pinned', storage) === 'yes';
}

export function keepPinned(
  pinned: boolean,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = browserStorage(),
): boolean {
  return store('jarvis-inbox-pinned', pinned ? 'yes' : null, storage);
}

export type EdgePanel = { open: false } | { open: true; card: EdgeCard | null };

export interface EdgeState {
  panel: EdgePanel;
  pinned: boolean;
}

export type EdgeEvent =
  | { type: 'open' }
  | { type: 'asked'; id: string }
  | { type: 'close'; why: InboxClose }
  | { type: 'pick'; card: EdgeCard }
  | { type: 'unpick' }
  | { type: 'answered'; waiting: readonly string[] }
  | { type: 'pin' };

const CLOSED: EdgePanel = { open: false };

export function firstEdgeState(pinned: boolean): EdgeState {
  return { panel: CLOSED, pinned };
}

function showing(state: EdgeState, card: (now: EdgeCard | null) => EdgeCard | null): EdgeState {
  if (!state.panel.open) return state;
  const next = card(state.panel.card);
  return next === state.panel.card ? state : { ...state, panel: { open: true, card: next } };
}

export function edgeState(state: EdgeState, event: EdgeEvent): EdgeState {
  switch (event.type) {
    case 'open':
      return state.panel.open ? state : { ...state, panel: { open: true, card: null } };
    case 'asked':
      return { ...state, panel: { open: true, card: { kind: 'action', id: event.id } } };
    case 'close':
      return state.panel.open && closes(event.why, state.pinned) ? { ...state, panel: CLOSED } : state;
    case 'pick':
      return showing(state, (now) => pickCard(now, event.card));
    case 'unpick':
      return showing(state, () => null);
    case 'answered':
      return showing(state, (now) => afterAnswered(now, event.waiting));
    case 'pin':
      return { ...state, pinned: !state.pinned };
  }
}
