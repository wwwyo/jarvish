// How well speech recognition hears the owner, shared by the wrapper (which collects the sentences and scores the runs
// for debug mode's tools and the settings window) and the app (which records the owner reading them and runs the
// models over the recordings, src-tauri/src/eval.rs). A set is sentences the owner said to Claude lately; the owner
// reads them aloud once, and each run transcribes those recordings with some models, with and without the owner's
// vocabulary, as the voice would. The score is the character error rate for Japanese and the word error rate for
// other languages: the edits that turn the sentence into what was heard, over the sentence's length, after both are
// written the same way (`written` below), so that writing the same thing another way (九 and 9) is not an error.
// Everything stays in the data folder on the Mac.

/** A word Jarvis should hear right: its right spelling, how it is said, and what speech recognition writes for it. */
export interface Word {
  word: string;
  /** How it is said (ふどき); the voice reads the word by the first. */
  readings: string[];
  /** What speech recognition writes for it (不動機). */
  mistakes: string[];
}

/** Where a set's sentences came from: Jarvis's own conversations, or the prompts typed to Claude Code. */
export const EVAL_SOURCES = ['jarvis', 'claude-code'] as const;
export type EvalSource = (typeof EVAL_SOURCES)[number];

/** set.json in the set's folder (eval/<id>/ in the data folder). */
export interface EvalSet {
  id: string;
  language: string;
  source: EvalSource;
  createdAt: string;
  sentences: string[];
}

/** One sentence as one model heard it, or why it could not. */
export type EvalItem = { index: number; text: string; ms: number } | { index: number; error: string };

/** One model over the set's recordings, with the vocabulary or without. */
export interface EvalResult {
  model: string;
  name: string;
  vocabulary: boolean;
  items: EvalItem[];
}

/** runs/<id>.json in the set's folder, written by the app (eval.rs). `hint` is the vocabulary the models were given. */
export interface EvalRun {
  id: string;
  at: string;
  hint: string;
  results: EvalResult[];
}

/** Hiragana turned into katakana; everything else as it is. */
export function katakana(text: string): string {
  return text.replace(/[ぁ-ゖ]/gu, (c) => String.fromCodePoint((c.codePointAt(0) ?? 0) + 0x60));
}

/**
 * `text` with the word written wherever one of its readings or mistakes stands (a hiragana one in katakana too),
 * longest first, in one pass.
 */
export function corrected(text: string, words: Word[]): string {
  const swaps = new Map<string, string>();
  for (const entry of words) {
    for (const way of [...entry.readings, ...entry.mistakes]) {
      for (const spelling of [way, katakana(way)]) {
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
 * The words in a recognizer's hint (`風土記=ふどき,不動機`, a line each), to correct a transcript as the voice does. The
 * hint does not tell readings from mistakes, and the correction needs no more: each way comes back as a mistake.
 */
export function wordsFromHint(hint: string): Word[] {
  return hint.split('\n').flatMap((line) => {
    const [word = '', ways = ''] = line.split('=', 2);
    if (word.trim() === '') return [];
    return [
      {
        word: word.trim(),
        readings: [],
        mistakes: ways
          .split(',')
          .map((w) => w.trim())
          .filter(Boolean),
      },
    ];
  });
}

/** Languages written without spaces between words, scored by characters. */
export function byCharacters(language: string): boolean {
  return ['ja', 'zh', 'yue', 'th', 'lo', 'my', 'km', 'bo'].includes(language);
}

/**
 * The units a sentence is scored in, written the same way whoever wrote it, so that only a difference in what was
 * said counts, not one in how it is written (see `written`): characters for Japanese, words for other languages.
 */
export function units(text: string, language: string): string[] {
  const plain = written(text, language);
  if (byCharacters(language)) return [...plain.replace(/[\p{P}\p{S}\p{Z}\s]/gu, '')];
  return englishNumbers(
    plain
      .replace(/[^\p{L}\p{N}\p{M}']+/gu, ' ')
      .split(' ')
      .map((word) => word.replace(/^'+|'+$/gu, ''))
      .filter(Boolean),
  );
}

/**
 * `text` written one way for every way of writing the same thing: NFKC (full-width letters and digits as half-width),
 * lower case, no thousands separators, and the percent sign as a word. In Japanese and Chinese, numbers in kanji as
 * digits (九 → 9, 三十五 → 35, 二〇二六 → 2026, 1万2千 → 12000). In Japanese, a few words as often written in kana
 * as in kanji (下さい, 出来, 欲し, 頂, 貰, 凄, 宜しく, 有難う, 致し), ヶ and ヵ as カ, and hiragana as katakana.
 * In English, the short forms spelt out (don't → do not, I'm → I am, cannot → can not) and okay as ok; numbers in
 * words become digits in `units`.
 */
export function written(text: string, language: string): string {
  let plain = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(?<=\d),(?=\d{3}(?!\d))/gu, '');
  if (language === 'ja' || language === 'zh' || language === 'yue') {
    plain = plain.replace(/[0-9〇零一二三四五六七八九十百千万億兆]+/gu, kanjiNumber);
  }
  if (language === 'ja') {
    plain = plain.replace(/%/gu, 'パーセント');
    for (const [kanji, kana] of KANA_WORDS) plain = plain.replaceAll(kanji, kana);
    return katakana(plain.replace(/[ヶヵ]/gu, 'カ'));
  }
  if (byCharacters(language)) return plain;
  plain = plain.replace(/[’‘]/gu, "'").replace(/%/gu, ' percent ');
  if (language !== 'en') return plain;
  return plain
    .replace(/\bcan't\b/gu, 'can not')
    .replace(/\bwon't\b/gu, 'will not')
    .replace(/\bshan't\b/gu, 'shall not')
    .replace(/\bcannot\b/gu, 'can not')
    .replace(/n't\b/gu, ' not')
    .replace(/'re\b/gu, ' are')
    .replace(/'ve\b/gu, ' have')
    .replace(/'ll\b/gu, ' will')
    .replace(/\bi'm\b/gu, 'i am')
    .replace(/\bokay\b/gu, 'ok');
}

/** Words as often written in kana as in kanji, and the kana they are scored as. */
const KANA_WORDS: readonly (readonly [string, string])[] = [
  ['下さい', 'ください'],
  ['出来', 'でき'],
  ['欲し', 'ほし'],
  ['頂', 'いただ'],
  ['貰', 'もら'],
  ['凄', 'すご'],
  ['宜しく', 'よろしく'],
  ['有難う', 'ありがとう'],
  ['致し', 'いたし'],
];

const KANJI_DIGITS: Record<string, number> = {
  〇: 0,
  零: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const SMALL_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };
const LARGE_UNITS: Record<string, number> = { 万: 1e4, 億: 1e8, 兆: 1e12 };

/** A run of digits and kanji numerals as digits; a run of digits alone as it is. */
function kanjiNumber(run: string): string {
  if (/^[0-9]+$/u.test(run)) return run;
  const digit = (c: string): number | undefined => (/[0-9]/u.test(c) ? Number(c) : KANJI_DIGITS[c]);
  // Digits with no 十, 百, 千 or larger read one by one: 二〇二六 is 2026.
  if ([...run].every((c) => digit(c) !== undefined)) return [...run].map((c) => String(digit(c))).join('');
  let total = 0;
  let section = 0;
  let current: number | null = null;
  for (const c of run) {
    const d = digit(c);
    if (d !== undefined) current = (current ?? 0) * 10 + d;
    else if (SMALL_UNITS[c] !== undefined) {
      section += (current ?? 1) * SMALL_UNITS[c];
      current = null;
    } else if (LARGE_UNITS[c] !== undefined) {
      total += (section + (current ?? 0) || 1) * LARGE_UNITS[c];
      section = 0;
      current = null;
    }
  }
  return String(total + section + (current ?? 0));
}

const ONES: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};
const SCALES: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9 };

/** English words with numbers in words as digits: nine → 9, twenty five → 25, a hundred and five → 105. */
function englishNumbers(words: readonly string[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < words.length) {
    const read = readNumber(words, i);
    if (read === null) {
      out.push(words[i] ?? '');
      i += 1;
    } else {
      out.push(String(read.value));
      i = read.next;
    }
  }
  return out;
}

/** The number in words starting at `start`, if one does, and the index after it. */
function readNumber(words: readonly string[], start: number): { value: number; next: number } | null {
  const kind = (word: string | undefined): 'one' | 'teen' | 'ten' | 'hundred' | 'scale' | null => {
    if (word === undefined) return null;
    if (word === 'hundred') return 'hundred';
    if (SCALES[word] !== undefined) return 'scale';
    const value = ONES[word];
    if (value === undefined) return null;
    return value < 10 ? 'one' : value < 20 ? 'teen' : 'ten';
  };
  let i = start;
  let total = 0;
  let current = 0;
  let last: ReturnType<typeof kind> | 'a' = null;
  if (words[i] === 'a' && (kind(words[i + 1]) === 'hundred' || kind(words[i + 1]) === 'scale')) {
    current = 1;
    last = 'a';
    i += 1;
  }
  while (i < words.length) {
    const word = words[i] ?? '';
    const k = kind(word);
    const afterLarge = last === 'hundred' || last === 'scale';
    if (word === 'and' && afterLarge && ['one', 'teen', 'ten'].includes(kind(words[i + 1]) ?? '')) {
      i += 1;
      continue;
    }
    // Each step must follow on from the last (twenty five, two hundred, three thousand); "five twenty" is two numbers.
    const follows =
      (k === 'one' && (last === null || last === 'ten' || afterLarge)) ||
      ((k === 'teen' || k === 'ten') && (last === null || afterLarge)) ||
      (k === 'hundred' && (last === 'one' || last === 'teen' || last === 'a' || last === null)) ||
      (k === 'scale' && last !== 'scale');
    if (!follows) break;
    if (k === 'hundred') current = (current || 1) * 100;
    else if (k === 'scale') {
      total += (current || 1) * (SCALES[word] ?? 1);
      current = 0;
    } else current += ONES[word] ?? 0;
    last = k;
    i += 1;
  }
  if (last === null || last === 'a') return null;
  return { value: total + current, next: i };
}

/** The fewest insertions, deletions and substitutions that turn `a` into `b`. */
export function editDistance(a: readonly string[], b: readonly string[]): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    previous = row;
  }
  return previous[b.length] ?? 0;
}

/** One sentence scored: what was said, what was heard (after the vocabulary's corrections), and the edits. */
export interface ScoredItem {
  index: number;
  sentence: string;
  heard: string;
  edits: number;
  length: number;
  ms: number;
}

/** One model, with the vocabulary or without, over the whole set. */
export interface ScoredResult {
  model: string;
  name: string;
  vocabulary: boolean;
  /** The set's error rate: every sentence's edits over every sentence's length, a sentence not transcribed counting
   * as all deleted (null with nothing to score). */
  rate: number | null;
  /** The mean time one sentence took. */
  ms: number | null;
  items: ScoredItem[];
  /** Sentences the model could not transcribe. */
  failed: number;
}

/** A run scored against its set, best first. */
export function scoreRun(set: EvalSet, run: EvalRun): ScoredResult[] {
  const words = wordsFromHint(run.hint);
  const scored = run.results.map((result) => {
    const items: ScoredItem[] = [];
    let failed = 0;
    // A sentence the model could not transcribe counts as heard as nothing: every unit deleted.
    let missed = 0;
    for (const item of result.items) {
      const sentence = set.sentences[item.index];
      if (sentence === undefined) continue;
      if ('error' in item) {
        failed += 1;
        missed += units(sentence, set.language).length;
        continue;
      }
      const heard = result.vocabulary ? corrected(item.text, words) : item.text;
      const said = units(sentence, set.language);
      items.push({
        index: item.index,
        sentence,
        heard,
        edits: editDistance(said, units(heard, set.language)),
        length: said.length,
        ms: item.ms,
      });
    }
    const length = items.reduce((sum, item) => sum + item.length, 0) + missed;
    const edits = items.reduce((sum, item) => sum + item.edits, 0) + missed;
    return {
      model: result.model,
      name: result.name,
      vocabulary: result.vocabulary,
      rate: length > 0 ? edits / length : null,
      ms: items.length > 0 ? items.reduce((sum, item) => sum + item.ms, 0) / items.length : null,
      items,
      failed,
    };
  });
  return scored.sort((a, b) => (a.rate ?? Infinity) - (b.rate ?? Infinity));
}
