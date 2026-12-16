export const FIELD_MAX_CHARACTERS = 200_000;
export const FIELD_SHOWN_CHARACTERS = 40_000;
export const MAX_BACKSPACES = 2_000;
export const SELECTED_MAX_CHARACTERS = 12_000;

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FieldText {
  app: string;
  pid: number;
  text: string;
}

export const FIELD_REPLACED = ['replaced', 'changed', 'gone', 'unsupported'] as const;

export type FieldReplaced = (typeof FIELD_REPLACED)[number];

export type FieldCall =
  | { method: 'read' }
  | { method: 'selected'; pid: number; bounds: WindowBounds }
  | { method: 'replace'; pid: number; expected: string; text: string };

export type FieldAnswer =
  { read: FieldText } | { selected: string | null } | { replaced: FieldReplaced } | { error: string };
