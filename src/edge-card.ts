import type { Pointed } from './pointed.ts';
import type { Seen } from './seen.ts';

export const EDGE_CARD_KINDS = ['action', 'inbox', 'past'] as const;

export type EdgeCardKind = (typeof EDGE_CARD_KINDS)[number];

export interface EdgeCard {
  kind: EdgeCardKind;
  id: string;
}

export interface Looking {
  space: string | null;
  card: EdgeCard | null;
  pointed: Pointed | null;
  seen: Seen | null;
}

export type Pointing = Pick<Looking, 'pointed' | 'seen'>;

export const LOOKING_AT_NOTHING: Looking = { space: null, card: null, pointed: null, seen: null };

export function sameCard(a: EdgeCard | null, b: EdgeCard | null): boolean {
  return a?.kind === b?.kind && a?.id === b?.id;
}
