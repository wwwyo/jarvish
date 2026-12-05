// Jarvis's replies as plain text. They are said aloud and shown as words in the notch, so Markdown's marks (code
// spans and fences, headings, lists, quotes, bold and italics, pictures, tables, rules) are taken out here, in code,
// before anything sees a reply: the notch, the voice, the stored conversation and the memory's raw log. What the
// marks held stays (a file name in a code span, a picture's words, a list item's words). The model is not asked to
// write without them: whatever it writes, the owner gets plain words.
//
// A web link is the one thing kept, in one form (`[words](https://…)`, src/links.ts), so the card can show it as a
// link to press and the voice can read its words and not its address. A link to anything but a web address keeps
// its words alone, and `<https://…>` becomes the bare address.
//
// Replies stream in as small pieces, so this runs as a stream: each piece goes out as soon as it is clear what it
// is, and only what is still in doubt (the start of a line that may be a list item, a `**` that may close, a `[`
// that may open a link) waits for the next piece or for the end of the text.
import { isWebAddress, keptLink } from '../src/links.ts';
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
const LINK = /^!?\[([^\]\n]*)\]\(((?:[^()\s]|\([^()\s]*\))*)(?:[ \t]+"[^"\n]*")?\)/;
/** What may still become a link: the words, the address so far. */
const LINK_START =
  /^(?:!|!?\[[^\]\n]*\]?|!?\[[^\]\n]*\]\((?:[^()\s]|\([^()\s]*\))*(?:\([^()\s]*|[ \t]+(?:"[^"\n]*"?)?)?)$/;
/** A web address written bare, as far as it goes. */
const ADDRESS = /^https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/;
/** An address in angle brackets (an autolink). */
const AUTOLINK = /^<(https?:\/\/[^\s<>]+)>/;
/** How long a link or an emphasis may be in doubt before its marks are taken as they are. */
const DOUBT_LIMIT = 400;
const PUNCTUATION = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;
const SPACE = /\s/;

/** One reply's text, Markdown in and plain text out, piece by piece. */
export class PlainStream {
  /** What came in and is not decided yet. */
  #held = '';
  #lineStart = true;
  #inFence = false;
  /** Inside a code span, how many backticks opened it (0 outside): its words are kept as they are. */
  #inCode = 0;
  /** The emphasis marks open on this line (a run of * or _), innermost last: their closing runs go too. */
  #open: string[] = [];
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
    // What comes after (the text after a step) starts afresh, on a line of its own.
    this.#inCode = 0;
    this.#inFence = false;
    this.#open = [];
    this.#lineStart = true;
    this.#before = '';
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
      this.#inCode = 0;
      this.#open = [];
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
      // A span closes on as many backticks as opened it; another run inside it is its words.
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
      // A _ inside a word (snake_case) is part of it.
      if (c === '_' && WORD.test(before) && WORD.test(after)) {
        this.#take(run);
        return marks;
      }
      // After words, the same run as one open on this line closes it.
      if (!loose(before) && this.#open.at(-1) === marks) {
        this.#open.pop();
        this.#take(run);
        return '';
      }
      // Before words, it opens one only when the same run closes it further on the line; until then it is in
      // doubt, and a line that ends without one keeps it as it is (2*3, *.ts, a lone * between spaces).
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
        // A picture is shown by its words; a link keeps its web address, to be pressed.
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
    // A bare address goes as it is: its _ and * are not marks.
    if (c === 'h' && !WORD.test(this.#before)) {
      const address = ADDRESS.exec(held);
      if (address && (address[0].length < held.length || final)) {
        // Marks right after it (**https://…**) close an emphasis; they are not the address's.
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

/**
 * Whether the run of marks at the text's start is closed later on its line: by the same run, after words, and not
 * inside a code span.
 */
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

/** Whether the text may still turn out to start a web address: a start of `https://`, or all of one so far. */
function mayBeAddress(text: string): boolean {
  return 'https://'.startsWith(text) || 'http://'.startsWith(text) || /^https?:\/\/[^\s]*$/.test(text);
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
