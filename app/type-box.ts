import type { Looking, Pointing } from '../src/edge-card.ts';

export function inTypeBox(draft: string, hearing: string | null): string {
  return hearing ?? draft;
}

export function typedText(value: string, hearing: string | null, images = 0): string | null {
  if (hearing !== null) return null;
  const text = value.trim();
  return text === '' && images === 0 ? null : text;
}

export function startsTyping(before: string, now: string): boolean {
  return before.trim() === '' && now.trim() !== '';
}

export function closesOnKey(key: string, composing: boolean): boolean {
  return key === 'Escape' && !composing;
}

const OWN_FOCUS = 'button, a, input, textarea, select, [contenteditable], [role="button"]';

export function refocusesOnClick(target: { closest(selector: string): unknown } | null, selected: string): boolean {
  if (selected !== '') return false;
  return !target?.closest(OWN_FOCUS);
}

export function dropsLastImage(key: string, draft: string, images: number): boolean {
  return key === 'Backspace' && draft === '' && images > 0;
}

export function typedLooking(now: Looking, at: Pointing): Looking {
  return { ...now, pointed: at.pointed, pointer: null };
}
