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

function rows(text: string): string[] {
  return screenLines(text).split('\n');
}

function rowStart(lines: readonly string[], index: number): number {
  let at = 0;
  for (let each = 0; each < index; each += 1) at += (lines[each] ?? '').length + 1;
  return at;
}

function sameRows(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((line, index) => line === b[index]);
}

export interface TypedRow {
  screen: string;
  fromEnd: number;
  was: string;
  row: string;
  below: string[];
  column: number;
  width: number;
  start: number;
  end: number;
  clean: boolean;
}

interface Split {
  column: number;
  width: number;
  clean: boolean;
}

function headFits(was: string, head: string): boolean {
  if (head.length <= was.length) return was.startsWith(head);
  return head.startsWith(was) && head.slice(was.length).trim() === '';
}

function onlyBlankTaken(rest: string, tail: string): boolean {
  if (tail.trim() === '') return rest === '';
  return /^\s/.test(tail) && rest.trimStart() === tail.trimStart();
}

function split(was: string, row: string, turn: string): Split | null {
  const wanted = asTyped(turn);
  if (wanted === '') return null;
  const form = typedForm(row);
  let best: Split | null = null;
  for (let unit = 0; unit < form.typed.length; unit += 1) {
    const column = form.starts[unit] ?? 0;
    if (unit > 0 && form.starts[unit - 1] === column) continue;
    const head = row.slice(0, column);
    if (!headFits(was, head)) break;
    if (!form.typed.startsWith(wanted, unit)) continue;
    const last = unit + wanted.length - 1;
    if (form.starts[last + 1] === form.starts[last]) continue;
    const end = form.ends[last] ?? row.length;
    const tail = head.length <= was.length ? was.slice(head.length) : '';
    const clean = onlyBlankTaken(row.slice(end), tail);
    if (best === null || clean || !best.clean) best = { column, width: end - column, clean };
  }
  return best;
}

function placed(lines: readonly string[], fromEnd: number, was: string, found: Split): TypedRow {
  const index = lines.length - 1 - fromEnd;
  const start = rowStart(lines, index) + found.column;
  return {
    screen: lines.join('\n'),
    fromEnd,
    was,
    row: lines[index] ?? '',
    below: lines.slice(index + 1),
    column: found.column,
    width: found.width,
    start,
    end: start + found.width,
    clean: found.clean,
  };
}

export function typedRow(before: string, after: string, turn: string): TypedRow | null {
  const was = rows(before);
  const now = rows(after);
  for (let fromEnd = 0; fromEnd < now.length; fromEnd += 1) {
    const row = now[now.length - 1 - fromEnd] ?? '';
    const old = was[was.length - 1 - fromEnd];
    if (row === old) continue;
    if (old === undefined) return null;
    const found = split(old, row, turn);
    return found === null ? null : placed(now, fromEnd, old, found);
  }
  return null;
}

function rowOf(text: string, typed: TypedRow): { lines: string[]; row: string | undefined; below: string[] } {
  const lines = rows(text);
  const index = lines.length - 1 - typed.fromEnd;
  return { lines, row: index < 0 ? undefined : lines[index], below: lines.slice(index + 1) };
}

export function stillTyped(text: string, typed: TypedRow): TypedRow | null {
  const { lines, row, below } = rowOf(text, typed);
  if (row !== typed.row || !sameRows(below, typed.below)) return null;
  return placed(lines, typed.fromEnd, typed.was, typed);
}

export function cleared(text: string, typed: TypedRow): boolean {
  const { row, below } = rowOf(text, typed);
  return row === typed.was && sameRows(below, typed.below);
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
