import { shownText, textPieces } from '../src/links.ts';
import { filePaths } from '../src/paths.ts';
import type { Item, OrbState } from './conversation.ts';

export interface NotchLine {
  who: 'owner' | 'jarvis';
  text: string;
  active: boolean;
  pace?: Pace;
  reaction?: string;
}

export interface Pace {
  from: number;
  to: number;
  ms: number;
  at: number;
}

export interface NotchLineInputs {
  hearing: string | null;
  saying: string | null;
  pace?: Pace | null;
  orb: OrbState;
  items: Item[];
  reacted?: boolean;
}

export const LINE_HOLD_MS = 6_000;

export function notchLine(inputs: NotchLineInputs): NotchLine | null {
  const heard = oneLine(inputs.hearing ?? '');
  if (heard) return { who: 'owner', text: heard, active: true };
  const said = oneLine(inputs.saying ?? '');
  if (said)
    return inputs.pace
      ? { who: 'jarvis', text: said, active: true, pace: inputs.pace }
      : { who: 'jarvis', text: said, active: true };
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

export interface Spoken {
  id: string;
  start: number;
  end: number;
}

export function answerText(item: Item & { kind: 'assistant' }): string {
  return item.parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n\n')
    .trim();
}

export function spokenIn(items: Item[], saying: string | null, last: Spoken | null): Spoken | null {
  if (!saying) return null;
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item?.kind !== 'assistant') continue;
    const range = spokenRange(answerText(item), saying, last?.id === item.id ? last.start : 0);
    if (range) return { id: item.id, ...range };
  }
  return null;
}

const LINK_TARGET = /\]\((?:[^()\s]|\([^()\s]*\))*\)/g;
const LINK_TAIL = /^\]\((?:[^()\s]|\([^()\s]*\))*\)/;
const LETTER = /[\p{L}\p{N}]/u;
const CLOSERS = /[。．！？!?.…」』）)\]”’"'*_~`]/u;

export function spokenRange(text: string, sentence: string, from = 0): { start: number; end: number } | null {
  const wanted = letters(sentence);
  if (wanted.key === '') return null;
  const written = letters(unread(text));
  const after = written.starts.findIndex((at) => at >= from);
  let found = after >= 0 ? written.key.indexOf(wanted.key, after) : -1;
  if (found < 0) found = written.key.indexOf(wanted.key);
  if (found < 0) return null;
  const start = written.starts[found] ?? 0;
  let end = written.ends[found + wanted.key.length - 1] ?? start;
  for (;;) {
    const tail = LINK_TAIL.exec(text.slice(end));
    if (tail) end += tail[0].length;
    else if (end < text.length && CLOSERS.test(text[end] ?? '')) end++;
    else break;
  }
  return { start, end };
}

function unread(text: string): string {
  let blanked = text.replace(LINK_TARGET, (target) => ' '.repeat(target.length));
  for (const piece of textPieces(text)) {
    if (!piece.href || piece.at !== piece.from) continue;
    blanked = blanked.slice(0, piece.from) + ' '.repeat(piece.to - piece.from) + blanked.slice(piece.to);
  }
  for (const path of filePaths(blanked)) {
    blanked =
      blanked.slice(0, path.from) +
      ' '.repeat(path.name.from - path.from) +
      blanked.slice(path.name.from, path.name.to) +
      ' '.repeat(path.to - path.name.to) +
      blanked.slice(path.to);
  }
  return blanked;
}

function letters(text: string): { key: string; starts: number[]; ends: number[] } {
  let key = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (let index = 0; index < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(index) ?? 0);
    if (LETTER.test(char)) {
      key += char;
      for (let unit = 0; unit < char.length; unit++) {
        starts.push(index);
        ends.push(index + char.length);
      }
    }
    index += char.length;
  }
  return { key, starts, ends };
}

export const CAPTION_FADE = 24;

export function captionShift(boxWidth: number, textWidth: number, at: number, fade = CAPTION_FADE): number {
  if (textWidth <= boxWidth) return 0;
  const centred = boxWidth / 2 - textWidth * Math.min(1, Math.max(0, at));
  return Math.min(fade, Math.max(boxWidth - textWidth - fade, centred));
}

export function captionFrames(boxWidth: number, textWidth: number, from: number, to: number, steps = 24): number[] {
  return Array.from({ length: steps + 1 }, (_, step) =>
    captionShift(boxWidth, textWidth, from + ((to - from) * step) / steps),
  );
}

export function turnsReading(turns: Map<string, boolean>, speaking: boolean): string[] {
  if (!speaking) for (const [turn, ended] of turns) if (ended) turns.delete(turn);
  return [...turns.keys()];
}

export function readSoFar(
  items: Item[],
  reading: readonly string[],
  reached: ReadonlyMap<string, number>,
  spoken: Spoken | null,
): Map<string, number> {
  const shown = new Map<string, number>();
  for (const turn of reading) {
    const answers = items.filter(
      (item): item is Item & { kind: 'assistant' } => item.kind === 'assistant' && item.turnId === turn,
    );
    const at = answers.findLastIndex((item) => item.id === spoken?.id || reached.has(item.id));
    answers.forEach((item, index) => {
      if (index < at) return;
      if (index > at) shown.set(item.id, 0);
      else if (spoken?.id === item.id) shown.set(item.id, spoken.start);
      else shown.set(item.id, reached.get(item.id) ?? 0);
    });
  }
  return shown;
}

const IN_WORD = /^[\p{L}\p{N}'’-]$/u;
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export function unfolded(sentence: string, pace: Pace | null | undefined, now: number): number {
  if (!pace) return sentence.length;
  const played = pace.ms > 0 ? Math.min(1, Math.max(0, (now - pace.at) / pace.ms)) : 1;
  const part = Math.min(1, Math.max(0, pace.from + (pace.to - pace.from) * played));
  let count = Math.ceil(sentence.length * part);
  const runsOn = (char: string | undefined) => char !== undefined && IN_WORD.test(char) && !UNSPACED.test(char);
  if (count > 0) while (count < sentence.length && runsOn(sentence[count - 1]) && runsOn(sentence[count])) count++;
  return count;
}
