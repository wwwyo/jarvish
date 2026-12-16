import { shownText, textPieces } from '@meow/shared/links.ts';

import type { Item, OrbState } from './conversation.ts';

export interface NotchLine {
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
  if (heard) return { text: heard, active: true };
  if (inputs.orb === 'offline') return null;
  if (inputs.orb === 'idle' && !inputs.reacted) return null;
  const said = inputs.items.findLast((item) => item.kind === 'user');
  const text = said ? oneLine(said.text) : '';
  if (!said || !text) return null;
  return said.reaction ? { text, active: false, reaction: said.reaction } : { text, active: false };
}

export function oneLine(text: string): string {
  return shownText(textPieces(text))
    .replace(/```[^`]*```/g, ' ')
    .replace(/`+|\*+|~~/g, '')
    .replace(/^\s*(?:#{1,6}|[-+]|\d+\.)\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function answerText(item: Item & { kind: 'assistant' }): string {
  return item.parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n\n')
    .trim();
}
