export const FIELD_MAX_CHARACTERS = 200_000;
export const FIELD_SHOWN_CHARACTERS = 40_000;
export const FIELD_BEFORE_TURN_CHARACTERS = 1_000;
export const SCREEN_AROUND_CHARACTERS = 4_000;
export const MAX_BACKSPACES = 2_000;

export interface FieldText {
  app: string;
  pid: number;
  text: string;
}

export const FIELD_REPLACED = ['replaced', 'changed', 'gone', 'unsupported'] as const;

export type FieldReplaced = (typeof FIELD_REPLACED)[number];

export type FieldCall = { method: 'read' } | { method: 'replace'; pid: number; expected: string; text: string };

export type FieldAnswer = { read: FieldText } | { replaced: FieldReplaced } | { error: string };
