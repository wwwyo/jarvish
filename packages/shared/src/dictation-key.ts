import { z } from 'zod';

export const MAC_KEY_CODES = {
  AltRight: 61,
  AltLeft: 58,
  MetaRight: 54,
  MetaLeft: 55,
  ControlRight: 62,
  ControlLeft: 59,
  ShiftRight: 60,
  ShiftLeft: 56,
  Fn: 63,
} as const;

export type HeldKey = keyof typeof MAC_KEY_CODES;

export const HELD_KEYS = Object.keys(MAC_KEY_CODES) as [HeldKey, ...HeldKey[]];
export const MAX_HELD_KEYS = 3;
export const DEFAULT_DICTATION_KEY: HeldKey[] = ['AltRight'];

export const DICTATION_KEY = z
  .array(z.enum(HELD_KEYS))
  .min(1)
  .max(MAX_HELD_KEYS)
  .refine((keys) => new Set(keys).size === keys.length);

export function isHeldKey(code: string): code is HeldKey {
  return HELD_KEYS.some((key) => key === code);
}

export function dictationKeyFrom(kept: unknown): HeldKey[] {
  const parsed = DICTATION_KEY.safeParse(kept);
  return parsed.success ? parsed.data : DEFAULT_DICTATION_KEY;
}

export function macKeyCodes(keys: readonly HeldKey[]): number[] {
  return keys.map((key) => MAC_KEY_CODES[key]);
}

export function sameKeys(a: readonly HeldKey[], b: readonly HeldKey[]): boolean {
  return a.length === b.length && a.every((key) => b.includes(key));
}
