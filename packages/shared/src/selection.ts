export const SELECTED_MAX_CHARACTERS = 12_000;

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SelectionCall {
  pid: number;
  bounds: WindowBounds;
}

export type SelectionAnswer = { selected: string | null } | { error: string };
