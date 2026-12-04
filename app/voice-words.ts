// What the voice does with words, kept apart from the audio (voice.ts) so it runs in tests: the command dictionary
// the wrapper keeps (GET /assistant; a stop phrase ends what Jarvis is saying and doing, and it keeps listening), the vocabulary the wrapper keeps (GET /vocabulary) so
// words are heard and read right, and Jarvis's streamed answer cut into sentences and cleaned for reading aloud.

/**
 * A phrase of the command dictionary and what it does: `stop`, `clear` (start the conversation over), or `call` (a
 * way of calling the assistant).
 */
export interface Command {
  phrase: string;
  action: 'stop' | 'clear' | 'call';
}

/**
 * The dictionary until the wrapper answers, the same as its defaults (wrapper/voice-commands.ts), so a stop works
 * from the first word.
 */
export const DEFAULT_COMMANDS: readonly Command[] = [
  ...['黙って', 'だまって', '静かに', 'しずかに', 'うるさい', 'ストップ', 'shut up', 'be quiet'].map(
    (phrase): Command => ({ phrase, action: 'stop' }),
  ),
  ...['会話をクリア', '新しい会話', 'clear the conversation', 'new conversation'].map((phrase): Command => ({
    phrase,
    action: 'clear',
  })),
  ...['ジャービス', 'ジャーヴィス', 'じゃーびす', 'Jarvis'].map((phrase): Command => ({ phrase, action: 'call' })),
];

/**
 * A stop phrase only counts with few other words around it, so one inside a longer sentence is sent as words. The
 * phrase itself may be as long as the dictionary allows.
 */
export const MAX_STOP_EXTRA = 8;

/** Width and case folded, spaces and punctuation dropped. */
export function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** What to do with one finished utterance: send it, stop Jarvis, or start the conversation over. */
export type Gate = 'pass' | 'stop' | 'clear';

/** The phrases in the wrapper's answer to GET /assistant; anything else is left out (null: no dictionary there). */
export function commandsFrom(body: unknown): Command[] | null {
  const commands = (body as { commands?: unknown } | null)?.commands;
  if (!Array.isArray(commands)) return null;
  return commands.flatMap((item) => {
    const { phrase, action } = (item ?? {}) as { phrase?: unknown; action?: unknown };
    return typeof phrase === 'string' && phrase !== '' && (action === 'stop' || action === 'clear' || action === 'call')
      ? [{ phrase, action }]
      : [];
  });
}

/**
 * Whether an utterance is a command of the dictionary. Stopping ends Jarvis's voice and its answer and nothing else:
 * it keeps listening, and the next words go to it as always.
 */
export class CommandGate {
  #stops: string[] = [];
  #clears: string[] = [];
  #calls: string[] = [];

  constructor(commands: readonly Command[] = DEFAULT_COMMANDS) {
    this.use(commands);
  }

  /** Takes a new dictionary (the owner edited it, or renamed the assistant). */
  use(commands: readonly Command[]): void {
    const of = (action: Command['action']) =>
      commands
        .filter((command) => command.action === action)
        .map((command) => normalize(command.phrase))
        .filter((phrase) => phrase.length > 0);
    // Longest first, so 「黙ってて」 is taken whole before 「黙って」 inside it.
    this.#stops = of('stop').sort((a, b) => b.length - a.length);
    this.#clears = of('clear').sort((a, b) => b.length - a.length);
    // Longest first, so a longer call goes whole before a shorter one inside it.
    this.#calls = of('call').sort((a, b) => b.length - a.length);
  }

  hear(text: string): Gate {
    const said = normalize(text);
    // The command's phrase is found first, so a call inside it ("Be" in "be quiet") leaves it whole; then "Jarvis,
    // stop": a call does not count toward the other words.
    const heardIn = (phrases: string[]) =>
      phrases.some((phrase) => {
        if (!said.includes(phrase)) return false;
        const rest = this.#calls.reduce((left, call) => left.split(call).join(''), said.split(phrase).join(''));
        return rest.length <= MAX_STOP_EXTRA;
      });
    // The longest phrase heard decides, so a stop phrase with a clear phrase inside it stays a stop.
    const clear = this.#clears.find((phrase) => heardIn([phrase]));
    const stop = this.#stops.find((phrase) => heardIn([phrase]));
    if (clear === undefined) return stop === undefined ? 'pass' : 'stop';
    return stop !== undefined && stop.length > clear.length ? 'stop' : 'clear';
  }
}

/** A word Jarvis should hear right, with the other ways it comes out (readings, spellings, mishearings). */
export interface Word {
  word: string;
  readings: string[];
}

/** The vocabulary the recognizer is given goes with every phrase, so it is kept to this many characters. */
export const MAX_HINT_CHARS = 1000;

const KANA = /^[ぁ-ゖァ-ヺー]+$/u;

/** The words in the wrapper's answer to GET /vocabulary; anything else is left out. */
export function vocabularyFrom(body: unknown): Word[] {
  const words = (body as { words?: unknown } | null)?.words;
  if (!Array.isArray(words)) return [];
  return words.flatMap((item) => {
    const { word, readings } = (item ?? {}) as { word?: unknown; readings?: unknown };
    if (typeof word !== 'string' || word === '') return [];
    const kept = Array.isArray(readings) ? readings.filter((r): r is string => typeof r === 'string' && r !== '') : [];
    return [{ word, readings: kept }];
  });
}

/** Hiragana turned into katakana; everything else as it is. */
export function katakana(text: string): string {
  return text.replace(/[ぁ-ゖ]/gu, (c) => String.fromCodePoint((c.codePointAt(0) ?? 0) + 0x60));
}

/** `text` with the word written wherever one of its other ways stands, longest first, in one pass. */
export function corrected(text: string, words: Word[]): string {
  const swaps = new Map<string, string>();
  for (const entry of words) {
    for (const reading of entry.readings) {
      for (const spelling of [reading, katakana(reading)]) {
        if (spelling && spelling !== entry.word && !swaps.has(spelling)) swaps.set(spelling, entry.word);
      }
    }
  }
  if (swaps.size === 0) return text;
  const ordered = [...swaps.keys()].sort((a, b) => b.length - a.length);
  let out = '';
  let i = 0;
  while (i < text.length) {
    const found = ordered.find((spelling) => text.startsWith(spelling, i));
    if (found) {
      out += swaps.get(found);
      i += found.length;
    } else {
      out += text[i];
      i += 1;
    }
  }
  return out;
}

/**
 * The words the recognizer should hear right, in the order they were added and cut to fit: a line each, the word,
 * then `=` and its other ways comma-separated (`風土記=ふどき,不動機`), as Haas takes its keywords. A word or a way
 * that would break a line (a comma or `=` in it) is left out.
 */
export function recognitionHint(words: Word[]): string {
  const clean = (text: string) => text.trim() !== '' && !/[=,\r\n]/u.test(text);
  let hint = '';
  for (const entry of words) {
    if (!clean(entry.word)) continue;
    const ways = [...new Set(entry.readings.map((r) => r.trim()))].filter((r) => clean(r) && r !== entry.word.trim());
    const line = ways.length > 0 ? `${entry.word.trim()}=${ways.join(',')}` : entry.word.trim();
    const next = hint ? `${hint}\n${line}` : line;
    if (next.length > MAX_HINT_CHARS) break;
    hint = next;
  }
  return hint;
}

/** `text` with each word that has a kana reading replaced by it, longest first, for the voice only. */
export function readAloud(text: string, words: Word[]): string {
  const spoken = words
    .map((entry) => ({ word: entry.word, kana: entry.readings.find((r) => KANA.test(r)) }))
    .filter((entry): entry is { word: string; kana: string } => entry.kana !== undefined)
    .sort((a, b) => b.word.length - a.word.length);
  let out = text;
  for (const { word, kana } of spoken) out = out.split(word).join(kana);
  return out;
}

/** One line of Markdown as it is read aloud: no marks, a link by its words, a table row by its cells. */
export function plain(line: string): string {
  return line
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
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
