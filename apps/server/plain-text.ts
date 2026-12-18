import { isWebAddress, keptLink } from '@navie/shared/links.ts';

import type { HarnessEvent } from './harness.ts';

const FENCE = /^ {0,3}(?:`{3,}|~{3,})/;
const FENCE_START = /^ {0,3}(?:`{1,2}|~{1,2})$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const RULE_START = /^ {0,3}([-*_])[ \t]*(?:\1[ \t]*)*$/;
const HEAD_MARK = /^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d{1,9}[.)][ \t]+)/;
const HEAD_START = /^[ \t]*(?:#{1,6}|[-*+]|[-*+][ \t]+\[[ xX]?\]?|\d{1,9}[.)]?)$/;
const TABLE_ROW = /^[ \t]*\|/;
const TABLE_RULE = /^[ \t|:-]+$/;
const LINK = /^!?\[([^\]\n]*)\]\(((?:[^()\s]|\([^()\s]*\))*)(?:[ \t]+"[^"\n]*")?\)/;
const LINK_START =
  /^(?:!|!?\[[^\]\n]*\]?|!?\[[^\]\n]*\]\((?:[^()\s]|\([^()\s]*\))*(?:\([^()\s]*|[ \t]+(?:"[^"\n]*"?)?)?)$/;
const ADDRESS = /^https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/;
const AUTOLINK = /^<(https?:\/\/[^\s<>]+)>/;
const DOUBT_LIMIT = 400;
const PUNCTUATION = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;
const SPACE = /\s/;

export type PlainPiece = { type: 'text'; text: string } | { type: 'code'; text: string };

export class PlainStream {
  #held = '';
  #lineStart = true;
  #code: string | null = null;
  #closed: string | null = null;
  #afterCode = false;
  #inCode = 0;
  #open: string[] = [];
  #before = '';

  push(piece: string): string {
    return textOf(this.pieces(piece));
  }

  end(): string {
    return textOf(this.close());
  }

  pieces(piece: string): PlainPiece[] {
    this.#held += piece;
    return this.#run(false);
  }

  close(): PlainPiece[] {
    const out = this.#run(true);
    const left = this.#code === null ? '' : codeOf(this.#code);
    if (left !== '') out.push({ type: 'code', text: left });
    this.#inCode = 0;
    this.#code = null;
    this.#afterCode = false;
    this.#open = [];
    this.#lineStart = true;
    this.#before = '';
    return out;
  }

  #run(final: boolean): PlainPiece[] {
    const out: PlainPiece[] = [];
    let text = '';
    for (;;) {
      const took = this.#lineStart ? this.#head(final) : this.#inline(final);
      if (took === null) break;
      text += took;
      if (this.#closed === null) continue;
      if (text !== '') out.push({ type: 'text', text });
      text = '';
      out.push({ type: 'code', text: this.#closed });
      this.#closed = null;
    }
    if (text !== '') out.push({ type: 'text', text });
    return out;
  }

  #head(final: boolean): string | null {
    if (this.#held === '') return null;
    const newline = this.#held.indexOf('\n');
    const whole = newline >= 0 || final;
    const line = newline >= 0 ? this.#held.slice(0, newline) : this.#held;
    const rest = newline >= 0 ? this.#held.slice(newline + 1) : '';
    if (FENCE.test(line)) {
      if (!whole) return null;
      if (this.#code === null) {
        this.#code = '';
      } else {
        const code = codeOf(this.#code);
        if (code !== '') this.#closed = code;
        this.#code = null;
        this.#afterCode = true;
      }
      this.#held = rest;
      this.#before = '\n';
      return '';
    }
    if (!whole && FENCE_START.test(line)) return null;
    if (this.#code !== null) {
      this.#lineStart = false;
      return '';
    }
    if (this.#afterCode) {
      if (!whole && line.trim() === '') return null;
      this.#afterCode = false;
      if (line.trim() === '' && newline >= 0) {
        this.#held = rest;
        return '';
      }
    }
    if (RULE.test(line) && whole) {
      this.#held = rest;
      this.#before = '\n';
      return '';
    }
    if (!whole && RULE_START.test(line)) return null;
    if (TABLE_ROW.test(line)) {
      if (!whole) return null;
      this.#held = rest;
      this.#before = '\n';
      if (TABLE_RULE.test(line)) return '';
      const cells = line
        .split('|')
        .map((cell) => cell.trim())
        .filter((cell) => cell !== '');
      return `${plainText(cells.join(' '))}${newline >= 0 ? '\n' : ''}`;
    }
    let head = line;
    for (;;) {
      const mark = HEAD_MARK.exec(head);
      if (!mark) break;
      head = head.slice(mark[0].length);
    }
    if (!whole && (HEAD_START.test(head) || HEAD_START.test(line))) return null;
    const dropped = line.length - head.trimStart().length;
    if (!whole && head.trim() === '') return null;
    this.#held = this.#held.slice(dropped);
    this.#lineStart = false;
    if (dropped > 0) this.#before = ' ';
    return '';
  }

  #inline(final: boolean): string | null {
    const held = this.#held;
    if (held === '') return null;
    const c = held[0] ?? '';
    if (c === '\n') {
      this.#take(1);
      this.#lineStart = true;
      this.#inCode = 0;
      this.#open = [];
      if (this.#code === null) return '\n';
      this.#code += '\n';
      return '';
    }
    if (this.#code !== null) {
      const newline = held.indexOf('\n');
      const words = newline >= 0 ? held.slice(0, newline) : held;
      this.#take(words.length);
      this.#code += words;
      return '';
    }
    if (c === '`') {
      const run = runOf(held, '`');
      if (run === held.length && !final) return null;
      this.#take(run);
      if (this.#inCode !== 0 && run !== this.#inCode) return held.slice(0, run);
      this.#inCode = this.#inCode === 0 ? run : 0;
      return '';
    }
    if (this.#inCode !== 0) {
      const stop = firstOf(held, '`\n');
      this.#take(stop);
      return held.slice(0, stop);
    }
    if (c === '*' || c === '_') {
      const run = runOf(held, c);
      if (run === held.length && !final) return null;
      const marks = held.slice(0, run);
      const after = held[run] ?? '';
      const before = this.#before;
      const loose = (ch: string) => ch === '' || SPACE.test(ch);
      if (c === '_' && WORD.test(before) && WORD.test(after)) {
        this.#take(run);
        return marks;
      }
      if (!loose(before) && this.#open.at(-1) === marks) {
        this.#open.pop();
        this.#take(run);
        return '';
      }
      if (!loose(after)) {
        const closes = closerAt(held, marks);
        if (closes) {
          this.#open.push(marks);
          this.#take(run);
          return '';
        }
        if (!final && !held.includes('\n') && held.length < DOUBT_LIMIT) return null;
      }
      this.#take(run);
      return marks;
    }
    if (c === '~') {
      const run = runOf(held, '~');
      if (run === held.length && !final) return null;
      this.#take(run);
      return run >= 2 ? '' : '~';
    }
    if (c === '\\') {
      if (held.length === 1 && !final) return null;
      const next = held[1] ?? '';
      if (PUNCTUATION.test(next)) {
        this.#take(2);
        return next;
      }
      this.#take(1);
      return '\\';
    }
    if (c === '[' || (c === '!' && (held[1] === '[' || (held.length === 1 && !final)))) {
      const link = LINK.exec(held);
      if (link) {
        this.#take(link[0].length);
        const words = plainText(link[1] ?? '');
        return c === '!' ? words : keptLink(words, link[2] ?? '');
      }
      if (!final && held.length < DOUBT_LIMIT && LINK_START.test(held)) return null;
      this.#take(1);
      return c;
    }
    if (c === '<') {
      const auto = AUTOLINK.exec(held);
      if (auto && isWebAddress(auto[1] ?? '')) {
        this.#take(auto[0].length);
        return auto[1] ?? '';
      }
      if (!final && held.length < DOUBT_LIMIT && /^<[^\s<>]*$/.test(held) && mayBeAddress(held.slice(1))) return null;
      this.#take(1);
      return '<';
    }
    if (c === 'h' && !WORD.test(this.#before)) {
      const address = ADDRESS.exec(held);
      if (address && (address[0].length < held.length || final)) {
        const words = address[0].replace(/[*_~]+$/, '');
        this.#take(words.length);
        return words;
      }
      if (!final && held.length < DOUBT_LIMIT && mayBeAddress(held)) return null;
    }
    const stop = firstOf(held, '\n`*_~\\[!<h', 1);
    this.#take(stop);
    return held.slice(0, stop);
  }

  #take(count: number): void {
    this.#before = this.#held[count - 1] ?? this.#before;
    this.#held = this.#held.slice(count);
  }
}

function textOf(pieces: PlainPiece[]): string {
  return pieces.map((piece) => (piece.type === 'text' ? piece.text : '')).join('');
}

function codeOf(code: string): string {
  const kept = code.replace(/\n+$/, '');
  return kept.trim() === '' ? '' : kept;
}

export function plainText(text: string): string {
  const stream = new PlainStream();
  return stream.push(text) + stream.end();
}

export class PlainReplies {
  #turnId: string | null = null;
  #stream = new PlainStream();

  pass(event: HarnessEvent): HarnessEvent[] {
    if (event.type === 'text-delta') {
      const out: HarnessEvent[] = [];
      if (this.#turnId !== event.turnId) {
        out.push(...this.#end());
        this.#turnId = event.turnId;
      }
      out.push(...this.#events(event.turnId, this.#stream.pieces(event.text)));
      return out;
    }
    const turnId = 'turnId' in event ? event.turnId : null;
    if (turnId === null || turnId !== this.#turnId) return [event];
    const out = this.#end();
    if (event.type === 'turn-end') {
      this.#turnId = null;
      this.#stream = new PlainStream();
    }
    return [...out, event];
  }

  #end(): HarnessEvent[] {
    const turnId = this.#turnId;
    const pieces = this.#stream.close();
    return turnId === null ? [] : this.#events(turnId, pieces);
  }

  #events(turnId: string, pieces: PlainPiece[]): HarnessEvent[] {
    return pieces.map((piece) =>
      piece.type === 'text'
        ? { type: 'text-delta', turnId, text: piece.text }
        : { type: 'snippet', turnId, text: piece.text },
    );
  }
}

function closerAt(text: string, marks: string): boolean {
  const mark = marks[0] ?? '';
  let code = false;
  for (let at = marks.length; at < text.length; at++) {
    const ch = text[at] ?? '';
    if (ch === '\n') return false;
    if (ch === '`') code = !code;
    if (code || ch !== mark) continue;
    const run = runOf(text.slice(at), mark);
    if (run === marks.length && !SPACE.test(text[at - 1] ?? ' ')) return true;
    at += run - 1;
  }
  return false;
}

function mayBeAddress(text: string): boolean {
  return 'https://'.startsWith(text) || 'http://'.startsWith(text) || /^https?:\/\/[^\s]*$/.test(text);
}

function runOf(text: string, mark: string): number {
  let count = 0;
  while (text[count] === mark) count++;
  return count;
}

function firstOf(text: string, marks: string, from = 0): number {
  for (let at = from; at < text.length; at++) if (marks.includes(text[at] ?? '')) return at;
  return text.length;
}
