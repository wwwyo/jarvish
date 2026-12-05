// The one line of the conversation the closed notch shows between its signal and the microphone (App.tsx): what is
// being said now, the owner's words as they are heard or what Jarvis is reading aloud, so the owner can follow the
// talk without opening the card. Kept apart from the page so it runs in tests.

import type { Item, OrbState } from './conversation.ts';

/** Whose words the line holds: the owner's sit on a round fill, as in the card. */
export interface NotchLine {
  who: 'owner' | 'jarvis';
  text: string;
}

export interface NotchLineInputs {
  /** The owner's words so far while they talk (use-voice.ts, hearing). */
  hearing: string | null;
  /** What Jarvis is reading aloud now (use-voice.ts, saying). */
  saying: string | null;
  /** What Jarvis is doing (conversation.ts, orbState). */
  orb: OrbState;
  /** The conversation the panel shows, oldest first (conversation.ts, recentExchanges). */
  items: Item[];
}

/** How long the line stays once nothing is being said, before the notch is only its signal again. */
export const LINE_HOLD_MS = 6_000;

/**
 * The line to show now, or null while nothing is being said. The owner's words while they talk come first, then
 * what Jarvis reads aloud; while Jarvis works on a turn without reading, its newest sentence as it comes in, or
 * before its first words the owner's that it answers.
 */
export function notchLine(inputs: NotchLineInputs): NotchLine | null {
  const heard = oneLine(inputs.hearing ?? '');
  if (heard) return { who: 'owner', text: heard };
  const said = oneLine(inputs.saying ?? '');
  if (said) return { who: 'jarvis', text: said };
  if (inputs.orb === 'idle' || inputs.orb === 'offline') return null;
  for (let index = inputs.items.length - 1; index >= 0; index--) {
    const item = inputs.items[index];
    if (item?.kind === 'user') {
      const text = oneLine(item.text);
      if (text) return { who: 'owner', text };
    } else if (item?.kind === 'assistant') {
      const text = lastSentence(item.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'));
      if (text) return { who: 'jarvis', text };
    }
  }
  return null;
}

/** Text on one line: Markdown's marks dropped and every run of spaces or line breaks made one space. */
export function oneLine(text: string): string {
  return text
    .replace(/```[^`]*```/g, ' ')
    .replace(/`+|\*+|~~/g, '')
    .replace(/^\s*(?:#{1,6}|[-+]|\d+\.)\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The last sentence of a text, on one line: what Jarvis wrote last, as it streams in. */
export function lastSentence(text: string): string {
  const sentences = text
    .split(/\n+|(?<=[。．！？!?])|(?<=\.)\s/)
    .map(oneLine)
    .filter((sentence) => sentence !== '');
  return sentences.at(-1) ?? '';
}
