import { withoutAddresses } from '../src/links.ts';
import type { Word } from '../src/transcription-eval.ts';

export { corrected, katakana, type Word } from '../src/transcription-eval.ts';

export const MAX_HINT_CHARS = 1000;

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

const EMOJI =
  /\p{Regional_Indicator}+|[#*0-9]?\uFE0F?\u20E3|\p{Extended_Pictographic}[\p{Emoji_Modifier}\uFE0E\uFE0F\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}[\p{Emoji_Modifier}\uFE0E\uFE0F]*)*/gu;

export function readAloud(text: string, words: Word[]): string {
  const spoken = words
    .flatMap((entry) => {
      const reading = entry.readings.find((r) => r.trim() !== '')?.trim();
      return reading && entry.word !== '' ? [{ word: entry.word, reading }] : [];
    })
    .sort((a, b) => b.word.length - a.word.length);
  let out = text;
  for (const { word, reading } of spoken) out = out.split(word).join(reading);
  return out.replace(EMOJI, '');
}

export function plain(line: string): string {
  return withoutAddresses(line.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1'))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/\|/g, ' ')
    .replace(/[*_~`]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const ENDS = /[。！？]|[.!?;:](?=\s)/u;

export class Sentences {
  #line = '';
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

const PAUSES = /[、，；：]|[,;:](?=\s)/gu;
const FIRST_PIECE_MIN = 6;
const FIRST_PIECE_SHORT = 20;
const REST_MIN = 4;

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

function firstEnd(text: string): number {
  const match = ENDS.exec(text);
  return match ? match.index + match[0].length : 0;
}
