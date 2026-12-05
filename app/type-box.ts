export function typedText(value: string): string | null {
  const text = value.trim();
  return text === '' ? null : text;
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
