// How well speech recognition hears the owner, shared by the wrapper (which collects the sentences and scores the runs
// for debug mode's tools and the settings window) and the app (which records the owner reading them and runs the
// models over the recordings, src-tauri/src/eval.rs). A set is sentences the owner said to Claude lately; the owner
// reads them aloud once, and each run transcribes those recordings with some models, with and without the owner's
// vocabulary, as the voice would. The score is the character error rate for Japanese and the word error rate for
// other languages: the edits that turn the sentence into what was heard, over the sentence's length, after both are
// written the same way (normalized below). Everything stays in the data folder on the Mac.

/** A word Jarvis should hear right, with the other ways it comes out (readings, spellings, mishearings). */
export interface Word {
  word: string;
  readings: string[];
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

/** The words in a recognizer's hint (`風土記=ふどき,不動機`, a line each), to correct a transcript as the voice does. */
export function wordsFromHint(hint: string): Word[] {
  return hint.split('\n').flatMap((line) => {
    const [word = '', ways = ''] = line.split('=', 2);
    if (word.trim() === '') return [];
    return [
      {
        word: word.trim(),
        readings: ways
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
 * The units a sentence is scored in, written the same way whoever wrote it: NFKC (full-width letters and digits as
 * half-width), lower case, and no punctuation or spaces. Characters for Japanese, words for other languages.
 */
export function units(text: string, language: string): string[] {
  const plain = text.normalize('NFKC').toLowerCase();
  if (byCharacters(language)) return [...plain.replace(/[\p{P}\p{S}\p{Z}\s]/gu, '')];
  return plain
    .replace(/[’‘]/gu, "'")
    .replace(/[^\p{L}\p{N}\p{M}']+/gu, ' ')
    .split(' ')
    .map((word) => word.replace(/^'+|'+$/gu, ''))
    .filter(Boolean);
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
