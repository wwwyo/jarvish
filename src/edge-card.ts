import type { Pointed } from './pointed.ts';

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
  otherApp: boolean;
}

export type Pointing = Pick<Looking, 'pointed' | 'otherApp'>;

export const LOOKING_AT_NOTHING: Looking = { space: null, card: null, pointed: null, otherApp: false };

export function sameCard(a: EdgeCard | null, b: EdgeCard | null): boolean {
  return a?.kind === b?.kind && a?.id === b?.id;
}
