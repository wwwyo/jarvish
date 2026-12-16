export const EDGE_CARD_KINDS = ['action', 'inbox', 'past'] as const;

export type EdgeCardKind = (typeof EDGE_CARD_KINDS)[number];

export interface EdgeCard {
  kind: EdgeCardKind;
  id: string;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface Looking {
  card: EdgeCard | null;
  pointer: ScreenPoint | null;
}

export type Pointing = Pick<Looking, 'pointer'>;

export const LOOKING_AT_NOTHING: Looking = { card: null, pointer: null };

export function sameCard(a: EdgeCard | null, b: EdgeCard | null): boolean {
  return a?.kind === b?.kind && a?.id === b?.id;
}
