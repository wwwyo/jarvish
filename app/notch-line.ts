import { shownText, textPieces } from '../src/links.ts';
import type { Item, OrbState } from './conversation.ts';

export interface NotchLine {
  who: 'owner' | 'jarvis';
  text: string;
  active: boolean;
  reaction?: string;
}

export interface NotchLineInputs {
  hearing: string | null;
  orb: OrbState;
  items: Item[];
  reacted?: boolean;
}

export const LINE_HOLD_MS = 6_000;

export function notchLine(inputs: NotchLineInputs): NotchLine | null {
  const heard = oneLine(inputs.hearing ?? '');
  if (heard) return { who: 'owner', text: heard, active: true };
  if (inputs.orb === 'offline') return null;
  if (inputs.orb === 'idle' && !inputs.reacted) return null;
  for (let index = inputs.items.length - 1; index >= 0; index--) {
    const item = inputs.items[index];
    if (item?.kind === 'user') {
      const text = oneLine(item.text);
      if (text)
        return item.reaction
          ? { who: 'owner', text, active: false, reaction: item.reaction }
          : { who: 'owner', text, active: false };
    } else if (item?.kind === 'assistant') {
      const text = lastSentence(item.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n'));
      if (text) return { who: 'jarvis', text, active: false };
    }
  }
  return null;
}

export function oneLine(text: string): string {
  return shownText(textPieces(text))
    .replace(/```[^`]*```/g, ' ')
    .replace(/`+|\*+|~~/g, '')
    .replace(/^\s*(?:#{1,6}|[-+]|\d+\.)\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function lastSentence(text: string): string {
  const sentences = text
    .split(/\n+|(?<=[。．！？!?])|(?<=\.)\s/)
    .map(oneLine)
    .filter((sentence) => sentence !== '');
  return sentences.at(-1) ?? '';
}

export function answerText(item: Item & { kind: 'assistant' }): string {
  return item.parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n\n')
    .trim();
}
