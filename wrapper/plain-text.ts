// Jarvis's replies as plain text. They are said aloud and shown as words in the notch, so Markdown's marks (code
// spans and fences, headings, lists, quotes, bold and italics, links, tables, rules) are taken out here, in code,
// before anything sees a reply: the notch, the voice, the stored conversation and the memory's raw log. What the
// marks held stays (a file name in a code span, a link's words, a list item's words). The model is not asked to
// write without them: whatever it writes, the owner gets plain words.
//
// Replies stream in as small pieces, so this runs as a stream: each piece goes out as soon as it is clear what it
// is, and only what is still in doubt (the start of a line that may be a list item, a `**` that may close, a `[`
// that may open a link) waits for the next piece or for the end of the text.
import type { HarnessEvent } from './harness.ts';

/** A fence line: ``` or ~~~ (and a language after it). */
const FENCE = /^ {0,3}(?:`{3,}|~{3,})/;
/** The start of a line that may still turn out to be a fence. */
const FENCE_START = /^ {0,3}(?:`{1,2}|~{1,2})$/;
/** A rule: three or more of the same -, * or _ alone on a line. */
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
/** A line that is only -, * or _ and spaces so far: it may be a rule. */
const RULE_START = /^ {0,3}([-*_])[ \t]*(?:\1[ \t]*)*$/;
/** One mark at the head of a line: a heading, a quote, a list item (- * + or a number), a task box. */
const HEAD_MARK = /^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d{1,9}[.)][ \t]+)/;
/** The head of a line that may still turn out to be a mark (no space after it yet). */
const HEAD_START = /^[ \t]*(?:#{1,6}|[-*+]|[-*+][ \t]+\[[ xX]?\]?|\d{1,9}[.)]?)$/;
/** A table's row. */
const TABLE_ROW = /^[ \t]*\|/;
/** A table's line under its head: only |, -, : and spaces. */
const TABLE_RULE = /^[ \t|:-]+$/;
/** A link or a picture: its words, its address and a title. */
const LINK = /^!?\[([^\]\n]*)\]\([^)\s]*(?:[ \t]+"[^"\n]*")?\)/;
/** What may still become a link: the words, the address so far. */
const LINK_START = /^(?:!|!?\[[^\]\n]*\]?|!?\[[^\]\n]*\]\([^)\n]*)$/;
/** How long a link may be in doubt before its marks are taken as they are. */
const LINK_LIMIT = 400;
const PUNCTUATION = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;
const SPACE = /\s/;

/** One reply's text, Markdown in and plain text out, piece by piece. */
export class PlainStream {
  /** What came in and is not decided yet. */
  #held = '';
  #lineStart = true;
  #inFence = false;
  /** Inside a code span: its words are kept as they are. */
  #inCode = false;
  /** The last character that came in (kept or not), for telling what a * or _ is. */
  #before = '';

  /** Takes in the next piece, and gives back what of the text is now plain. */
  push(piece: string): string {
    this.#held += piece;
    return this.#run(false);
  }

  /** The text ends (or stops for a step): everything held is decided as it is. */
  end(): string {
    const out = this.#run(true);
    this.#inCode = false;
    this.#inFence = false;
    return out;
  }

  #run(final: boolean): string {
    let out = '';
    for (;;) {
      const took = this.#lineStart ? this.#head(final) : this.#inline(final);
      if (took === null) break;
      out += took;
    }
    return out;
  }

  /** At the start of a line: drops a fence, a rule or the table's line, and the marks at its head. */
  #head(final: boolean): string | null {
    if (this.#held === '') return null;
    const newline = this.#held.indexOf('\n');
    const whole = newline >= 0 || final;
    const line = newline >= 0 ? this.#held.slice(0, newline) : this.#held;
    const rest = newline >= 0 ? this.#held.slice(newline + 1) : '';
    if (FENCE.test(line)) {
      if (!whole) return null;
      this.#inFence = !this.#inFence;
      this.#held = rest;
      this.#before = '\n';
      return '';
    }
    if (!whole && FENCE_START.test(line)) return null;
    if (this.#inFence) {
      this.#lineStart = false;
      return '';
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
    // The marks and the spaces after them go; the line's words follow.
    const dropped = line.length - head.trimStart().length;
    if (!whole && head.trim() === '') return null;
    this.#held = this.#held.slice(dropped);
    this.#lineStart = false;
    if (dropped > 0) this.#before = ' ';
    return '';
  }

  /** Within a line: drops the marks around words and keeps the words. */
  #inline(final: boolean): string | null {
    const held = this.#held;
    if (held === '') return null;
    const c = held[0] ?? '';
    if (c === '\n') {
      this.#take(1);
      this.#lineStart = true;
      this.#inCode = false;
      return '\n';
    }
    if (this.#inFence) {
      const newline = held.indexOf('\n');
      const words = newline >= 0 ? held.slice(0, newline) : held;
      this.#take(words.length);
      return words;
    }
    if (c === '`') {
      const run = runOf(held, '`');
      if (run === held.length && !final) return null;
      this.#take(run);
      this.#inCode = !this.#inCode;
      return '';
    }
    if (this.#inCode) {
      const stop = firstOf(held, '`\n');
      this.#take(stop);
      return held.slice(0, stop);
    }
    if (c === '*' || c === '_') {
      const run = runOf(held, c);
      if (run === held.length && !final) return null;
      const after = held[run] ?? '';
      const before = this.#before;
      const loose = (ch: string) => ch === '' || SPACE.test(ch);
      // A * between spaces is a times sign, and a _ inside a word (snake_case) is part of it.
      const keep = c === '*' ? loose(before) && loose(after) : WORD.test(before) && WORD.test(after);
      this.#take(run);
      return keep ? held.slice(0, run) : '';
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
        return plainText(link[1] ?? '');
      }
      if (!final && held.length < LINK_LIMIT && LINK_START.test(held)) return null;
      this.#take(1);
      return c;
    }
    const stop = firstOf(held, '\n`*_~\\[!', 1);
    this.#take(stop);
    return held.slice(0, stop);
  }

  #take(count: number): void {
    this.#before = this.#held[count - 1] ?? this.#before;
    this.#held = this.#held.slice(count);
  }
}

/** A whole text as plain text. */
export function plainText(text: string): string {
  const stream = new PlainStream();
  return stream.push(text) + stream.end();
}

/**
 * The answers of one conversation's turns made plain on their way from the harness: text-delta events carry plain
 * text, and what one held back goes out as a last text-delta before anything else of its turn (a step, the end).
 */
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
      const text = this.#stream.push(event.text);
      if (text !== '') out.push({ ...event, text });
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
    const text = this.#stream.end();
    return turnId !== null && text !== '' ? [{ type: 'text-delta', turnId, text }] : [];
  }
}

/** How many of `mark` the text starts with. */
function runOf(text: string, mark: string): number {
  let count = 0;
  while (text[count] === mark) count++;
  return count;
}

/** Where the first of `marks` is in the text, from `from` on; the text's length when there is none. */
function firstOf(text: string, marks: string, from = 0): number {
  for (let at = from; at < text.length; at++) if (marks.includes(text[at] ?? '')) return at;
  return text.length;
}
