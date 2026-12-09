import type { EdgeCard } from '../src/edge-card.ts';
import { afterAnswered, pickCard } from './action-stack.ts';

export type EdgePanel = { open: false } | { open: true; card: EdgeCard | null };

export type EdgeEvent =
  | { type: 'open' }
  | { type: 'asked'; id: string }
  | { type: 'close' }
  | { type: 'pick'; card: EdgeCard }
  | { type: 'unpick' }
  | { type: 'answered'; waiting: readonly string[] };

export const CLOSED_EDGE: EdgePanel = { open: false };

function showing(panel: EdgePanel, card: (now: EdgeCard | null) => EdgeCard | null): EdgePanel {
  if (!panel.open) return panel;
  const next = card(panel.card);
  return next === panel.card ? panel : { open: true, card: next };
}

export function edgeState(panel: EdgePanel, event: EdgeEvent): EdgePanel {
  switch (event.type) {
    case 'open':
      return panel.open ? panel : { open: true, card: null };
    case 'asked':
      return { open: true, card: { kind: 'action', id: event.id } };
    case 'close':
      return panel.open ? CLOSED_EDGE : panel;
    case 'pick':
      return showing(panel, (now) => pickCard(now, event.card));
    case 'unpick':
      return showing(panel, () => null);
    case 'answered':
      return showing(panel, (now) => afterAnswered(now, event.waiting));
  }
}
