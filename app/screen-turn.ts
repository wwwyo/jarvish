import { MAX_BACKSPACES } from '../src/field.ts';

const QUOTES: Record<string, string> = { '‘': "'", '’': "'", '‚': "'", '“': '"', '”': '"', '„': '"' };

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function asTyped(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’‚“”„]/g, (quote) => QUOTES[quote] ?? quote)
    .replace(/\s+/g, '');
}

interface TypedForm {
  typed: string;
  starts: number[];
  ends: number[];
}

function typedForm(text: string): TypedForm {
  let typed = '';
  const starts: number[] = [];
  const ends: number[] = [];
  for (const { segment, index } of graphemes.segment(text)) {
    const form = asTyped(segment);
    typed += form;
    for (let unit = 0; unit < form.length; unit += 1) {
      starts.push(index);
      ends.push(index + segment.length);
    }
  }
  return { typed, starts, ends };
}

export function screenLines(text: string): string {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd());
  while (lines.at(-1) === '') lines.pop();
  return lines.join('\n');
}

export interface OnScreen {
  screen: string;
  start: number;
  end: number;
  row: number;
  head: string;
  rest: string;
}

export type Found = OnScreen | 'missing' | 'many';

export function findOnScreen(text: string, turn: string): Found {
  const wanted = asTyped(turn);
  if (wanted === '') return 'missing';
  const screen = screenLines(text);
  const form = typedForm(screen);
  const at = form.typed.indexOf(wanted);
  if (at < 0) return 'missing';
  if (form.typed.indexOf(wanted, at + 1) >= 0) return 'many';
  const start = form.starts[at] ?? 0;
  const end = form.ends[at + wanted.length - 1] ?? screen.length;
  const lineStart = screen.lastIndexOf('\n', start - 1) + 1;
  return {
    screen,
    start,
    end,
    row: screen.slice(0, start).split('\n').length - 1,
    head: screen.slice(lineStart, start),
    rest: screen.slice(end),
  };
}

export function sameSpot(a: OnScreen, b: OnScreen): boolean {
  return a.row === b.row && a.head === b.head && a.rest === b.rest;
}

export function cleared(text: string, was: OnScreen): boolean {
  const row = screenLines(text).split('\n')[was.row] ?? '';
  const tail = was.rest.split('\n')[0] ?? '';
  return asTyped(row) === asTyped(was.head + tail);
}

function startsInPair(text: string, at: number): boolean {
  const unit = text.charCodeAt(at);
  return unit >= 0xdc00 && unit <= 0xdfff;
}

export function linesBefore(screen: string, at: number, max: number): string {
  let from = Math.max(0, at - max);
  if (from > 0 && screen[from - 1] !== '\n') {
    const next = screen.indexOf('\n', from);
    if (next >= 0 && next < at) from = next + 1;
    else if (startsInPair(screen, from)) from += 1;
  }
  return screen.slice(from, at);
}

export function linesAfter(screen: string, at: number, max: number): string {
  let to = Math.min(screen.length, at + max);
  if (to < screen.length && screen[to] !== '\n') {
    const last = screen.lastIndexOf('\n', to - 1);
    if (last >= at) to = last;
    else if (startsInPair(screen, to)) to -= 1;
  }
  return screen.slice(at, to);
}

export function backspaces(typed: string): number | null {
  let count = 0;
  for (const { segment } of graphemes.segment(typed)) {
    if ([...segment].length !== 1 || /\p{Cc}/u.test(segment)) return null;
    count += 1;
  }
  return count > 0 && count <= MAX_BACKSPACES ? count : null;
}
