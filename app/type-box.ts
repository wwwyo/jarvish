// The box at the foot of the open card, for what is easier typed or pasted than said: a link, a path, a command.
// Talking stays the way in; the box only stands beside it. The card takes the keys as it opens (focusPanel), so
// the owner types or pastes at once: Enter sends, Shift+Enter starts a new line, Escape closes the card.

/** What Enter sends from the box: the words with the blank lines and spaces around them gone; null for nothing. */
export function typedText(value: string): string | null {
  const text = value.trim();
  return text === '' ? null : text;
}

/**
 * Whether the owner just started typing (the box held nothing and now holds words): Jarvis is got ready then, as
 * when they start talking, so Claude Code's start does not hold up the answer to what they type.
 */
export function startsTyping(before: string, now: string): boolean {
  return before.trim() === '' && now.trim() !== '';
}

/** Whether a key in the box closes the card: Escape, unless it only ends a Japanese input conversion. */
export function closesOnKey(key: string, composing: boolean): boolean {
  return key === 'Escape' && !composing;
}

/** The parts of the card a click is for, which keep what the click gives them. */
const OWN_FOCUS = 'button, a, input, textarea, select, [contenteditable], [role="button"]';

/**
 * Whether a click in the open card sends the keys back to the box: anywhere but on a part with a use of its own,
 * and not when the click chose words to copy.
 */
export function refocusesOnClick(target: { closest(selector: string): unknown } | null, selected: string): boolean {
  if (selected !== '') return false;
  return !target?.closest(OWN_FOCUS);
}
