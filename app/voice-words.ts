// What the voice does with words, kept apart from the audio (voice.ts) so it runs in tests: the vocabulary the
// wrapper keeps (GET /vocabulary) so words are heard and read right, and Jarvis's streamed answer cut into sentences
// and cleaned for reading aloud.

import { withoutAddresses } from '../src/links.ts';
import type { Word } from '../src/transcription-eval.ts';

export { corrected, katakana, type Word } from '../src/transcription-eval.ts';

/** The vocabulary the recognizer is given goes with every phrase, so it is kept to this many characters. */
export const MAX_HINT_CHARS = 1000;

/** The words in the wrapper's answer to GET /vocabulary; anything else is left out. */
export function vocabularyFrom(body: unknown): Word[] {
  const words = (body as { words?: unknown } | null)?.words;
  if (!Array.isArray(words)) return [];
  return words.flatMap((item) => {
    const { word, readings, mistakes } = (item ?? {}) as { word?: unknown; readings?: unknown; mistakes?: unknown };
    if (typeof word !== 'string' || word === '') return [];
    return [{ word, readings: strings(readings), mistakes: strings(mistakes) }];
  });
}

function strings(list: unknown): string[] {
  return Array.isArray(list) ? list.filter((each): each is string => typeof each === 'string' && each !== '') : [];
}

/**
 * The words the recognizer should hear right, in the order they were added and cut to fit: a line each, the word,
 * then `=` and its readings and mistakes comma-separated (`風土記=ふどき,不動機`), as Haas takes its keywords. A word
 * or a way that would break a line (a comma or `=` in it) is left out.
 */
export function recognitionHint(words: Word[]): string {
  const clean = (text: string) => text.trim() !== '' && !/[=,\r\n]/u.test(text);
  let hint = '';
  for (const entry of words) {
    if (!clean(entry.word)) continue;
    const ways = [...new Set([...entry.readings, ...entry.mistakes].map((r) => r.trim()))].filter(
      (r) => clean(r) && r !== entry.word.trim(),
    );
    const line = ways.length > 0 ? `${entry.word.trim()}=${ways.join(',')}` : entry.word.trim();
    const next = hint ? `${hint}\n${line}` : line;
    if (next.length > MAX_HINT_CHARS) break;
    hint = next;
  }
  return hint;
}

/**
 * `text` with each word that has a reading replaced by its first, longest word first, for the voice only, so that every
 * voice says the word the same way (one voice may read Jarvis as ジャービス, another spell it out).
 */
export function readAloud(text: string, words: Word[]): string {
  const spoken = words
    .flatMap((entry) => {
      const reading = entry.readings.find((r) => r.trim() !== '')?.trim();
      return reading && entry.word !== '' ? [{ word: entry.word, reading }] : [];
    })
    .sort((a, b) => b.word.length - a.word.length);
  let out = text;
  for (const { word, reading } of spoken) out = out.split(word).join(reading);
  return out;
}

/**
 * One line of Markdown as it is read aloud: no marks, a link by its words and never an address, a table row by its
 * cells.
 */
export function plain(line: string): string {
  return withoutAddresses(line.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1'))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/\|/g, ' ')
    .replace(/[*_~`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Where a sentence ends: a full stop of Japanese, or a Latin one followed by a space (so a link or a URL holds). */
const ENDS = /[。！？]|[.!?;:](?=\s)/u;

/**
 * Jarvis's streamed answer cut into sentences, each ready to read aloud. Code blocks and table rules are not
 * read. `push` takes each piece as it comes and returns the sentences it finished; `flush` returns the rest.
 */
export class Sentences {
  /** The line still being written. */
  #line = '';
  /** The start of a sentence already taken off an earlier part of the line. */
  #pending = '';
  #inCode = false;

  push(text: string): string[] {
    const out: string[] = [];
    this.#line += text;
    let newline = this.#line.indexOf('\n');
    while (newline >= 0) {
      this.#end(this.#line.slice(0, newline), out);
      this.#line = this.#line.slice(newline + 1);
      newline = this.#line.indexOf('\n');
    }
    // Whole sentences can be read before the line ends, but not inside a code block, and not while the line may
    // still turn out to be a fence or a table.
    if (!this.#inCode && !/^\s*(`|\|)/.test(this.#pending + this.#line)) {
      let cut = firstEnd(this.#line);
      while (cut > 0) {
        this.#say(this.#pending + this.#line.slice(0, cut), out);
        this.#pending = '';
        this.#line = this.#line.slice(cut);
        cut = firstEnd(this.#line);
      }
    }
    return out;
  }

  flush(): string[] {
    const out: string[] = [];
    this.#end(this.#line, out);
    this.#line = '';
    this.#inCode = false;
    return out;
  }

  /** A line that ended: its sentences, the last one read even without a full stop (a heading, a list item). */
  #end(rest: string, out: string[]): void {
    const line = this.#pending + rest;
    this.#pending = '';
    if (/^\s*```/.test(line)) {
      this.#inCode = !this.#inCode;
      return;
    }
    if (this.#inCode || /^\s*\|?\s*:?-{3,}/.test(line)) return;
    let left = `${line}\n`;
    let cut = firstEnd(left);
    while (cut > 0) {
      this.#say(left.slice(0, cut), out);
      left = left.slice(cut);
      cut = firstEnd(left);
    }
    this.#say(left, out);
  }

  #say(sentence: string, out: string[]): void {
    const read = plain(sentence);
    if (read) out.push(read);
  }
}

/** Where a sentence pauses: a Japanese comma, or a Latin one followed by a space (so 3,000 and 10:30 hold). */
const PAUSES = /[、，；：]|[,;:](?=\s)/gu;
/** A first piece shorter than this is not worth reading on its own ("はい、", "Sure,"). */
const FIRST_PIECE_MIN = 6;
/** A sentence this short is read whole. */
const FIRST_PIECE_SHORT = 20;
/** Nor is a piece left after the cut this short. */
const REST_MIN = 4;

/**
 * The sentence that starts Jarvis's voice, cut at its first pause: the engine reads the whole of what it is given
 * before a sound plays, so a short first piece is heard sooner and the rest is read while it plays.
 */
export function firstPieces(sentence: string): string[] {
  const text = sentence.trim();
  if ([...text].length <= FIRST_PIECE_SHORT) return [text];
  for (const pause of text.matchAll(PAUSES)) {
    const cut = pause.index + pause[0].length;
    const head = text.slice(0, cut).trim();
    const rest = text.slice(cut).trim();
    if ([...head].length < FIRST_PIECE_MIN) continue;
    if ([...rest].length < REST_MIN) break;
    return [head, rest];
  }
  return [text];
}

/** The index just after the first sentence end, or 0. */
function firstEnd(text: string): number {
  const match = ENDS.exec(text);
  return match ? match.index + match[0].length : 0;
}
