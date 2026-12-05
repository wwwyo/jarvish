// The words Jarvis should hear right: names and terms speech recognition gets wrong ("風土記" heard as "不動機").
// Each has three parts: its one right spelling, its readings (ふどき: how it is said; the voice reads the word by the
// first one, whatever the voice), and its mistakes (不動機: what speech recognition writes for it). They are fixed
// where the words come in, not later in what Jarvis remembers: the voice hands the words with their readings and
// mistakes to the recognizer as a hint before it transcribes, and writes the word wherever a transcript has one of
// its readings or mistakes.
// The owner keeps the list by asking Jarvis, through the tools here, or in the settings window's speech recognition
// tab (app.ts's /vocabulary routes, through keepWord here); the voice reads it from the wrapper. Nothing else fills
// or reads it.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

export interface VocabularyWord {
  /** The right spelling. */
  word: string;
  /** How it is said (ふどき); the voice reads the word by the first. A transcript with one gets the word. */
  readings: string[];
  /** What speech recognition writes for it (不動機). A transcript with one gets the word. */
  mistakes: string[];
}

/** Where the words are kept (the wrapper's Store). */
export interface VocabularyStore {
  words(): VocabularyWord[];
  setWord(word: string, readings: string[], mistakes: string[]): void;
  removeWord(word: string): boolean;
}

/** The recognizer's hint is kept short; more words than this would be cut anyway. */
export const MAX_WORDS = 200;
const MAX_WORD = 40;
/** The most readings, and the most mistakes, a word keeps. */
const MAX_WAYS = 20;

const KANA = /^[ぁ-ゖァ-ヺー・]+$/u;

/**
 * A word kept before readings and mistakes were apart had one list of both: its kana ones become readings and the
 * rest mistakes (the voice read the word by its first kana one).
 */
export function splitWays(ways: string[]): { readings: string[]; mistakes: string[] } {
  return { readings: ways.filter((way) => KANA.test(way)), mistakes: ways.filter((way) => !KANA.test(way)) };
}

const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n\t]*$/, 'one line');
const setInput = z.object({
  word: oneLine(MAX_WORD),
  readings: z.array(oneLine(MAX_WORD)).max(MAX_WAYS).optional(),
  mistakes: z.array(oneLine(MAX_WORD)).max(MAX_WAYS).optional(),
});
const removeInput = z.object({ word: oneLine(MAX_WORD) });

/** Why a word could not be kept. */
export type NotKept = 'bad-word' | 'full';

/**
 * Adds a word or fixes one already there (its readings and mistakes replaced), for the tool and the settings window
 * alike. Answers whether it was added or fixed, or why it was not kept.
 */
export function keepWord(store: VocabularyStore, input: unknown): 'added' | 'fixed' | NotKept {
  const parsed = setInput.safeParse(input);
  if (!parsed.success) return 'bad-word';
  const { word } = parsed.data;
  const readings = [...new Set(parsed.data.readings ?? [])].filter((reading) => reading !== word);
  // A way given as both is a reading: the voice may read the word by it.
  const mistakes = [...new Set(parsed.data.mistakes ?? [])].filter(
    (mistake) => mistake !== word && !readings.includes(mistake),
  );
  const known = store.words().some((entry) => entry.word === word);
  if (!known && store.words().length >= MAX_WORDS) return 'full';
  store.setWord(word, readings, mistakes);
  return known ? 'fixed' : 'added';
}

const renameInput = setInput.extend({ was: oneLine(MAX_WORD) });

/**
 * Puts a word under another spelling (`was` is the one it had), its readings and mistakes as given, for the settings
 * window. Answers why not when the old one is not there or the new one is another word already.
 */
export function renameWord(store: VocabularyStore, input: unknown): 'renamed' | NotKept | 'no-such-word' | 'taken' {
  const parsed = renameInput.safeParse(input);
  if (!parsed.success) return 'bad-word';
  const { was, ...rest } = parsed.data;
  const words = store.words();
  if (!words.some((entry) => entry.word === was)) return 'no-such-word';
  if (was === rest.word) return keepWord(store, rest) === 'bad-word' ? 'bad-word' : 'renamed';
  if (words.some((entry) => entry.word === rest.word)) return 'taken';
  store.removeWord(was);
  const kept = keepWord(store, rest);
  return kept === 'added' || kept === 'fixed' ? 'renamed' : kept;
}

/** Removes a word; false when it is not there or not one line. */
export function dropWord(store: VocabularyStore, input: unknown): boolean {
  const parsed = removeInput.safeParse(input);
  return parsed.success && store.removeWord(parsed.data.word);
}

export function registerVocabularyTools(server: McpServer, store: VocabularyStore): void {
  server.registerTool(
    'vocabulary_list',
    {
      title: 'List the speech vocabulary',
      description:
        'Lists the speech vocabulary (names and words that speech-to-text should get right), each as its right spelling, its readings and its mistakes (what speech-to-text writes for it).',
      inputSchema: {},
    },
    async () => {
      const words = store.words();
      if (words.length === 0) return text('The vocabulary is empty.');
      return text(words.map(describe).join('\n'));
    },
  );

  server.registerTool(
    'vocabulary_set',
    {
      title: 'Add or fix a word in the speech vocabulary',
      description: `When the user asks, adds a word to the speech vocabulary or fixes one already there (when fixing, pass every reading and mistake again: the ones not passed are dropped). word is the right spelling (e.g. 風土記, Jarvis). readings is how it is said, in the user's language (e.g. ふどき, ジャービス): when spoken, the word is read as the first one. mistakes is what speech-to-text writes for it instead (e.g. 不動機, Jervis). Any reading or mistake in what was heard is replaced by word. Up to ${MAX_WAYS} of each; they may be left out. The vocabulary holds up to ${MAX_WORDS} words.`,
      inputSchema: {
        word: z.string().describe('The right spelling'),
        readings: z
          .array(z.string())
          .optional()
          .describe(`How it is said; the first is what the voice reads (up to ${MAX_WAYS})`),
        mistakes: z
          .array(z.string())
          .optional()
          .describe(`What speech-to-text writes for it instead (up to ${MAX_WAYS})`),
      },
    },
    async (input) => {
      const kept = keepWord(store, input);
      if (kept === 'bad-word') {
        return failed(
          `Give the word and each reading and mistake as one line of 1 to ${MAX_WORD} characters, and at most ${MAX_WAYS} readings and ${MAX_WAYS} mistakes.`,
        );
      }
      if (kept === 'full') {
        return failed(
          `The vocabulary holds up to ${MAX_WORDS} words. Remove words that are no longer needed before adding one.`,
        );
      }
      const word = String((input as { word: string }).word).trim();
      return text(kept === 'fixed' ? `Fixed "${word}".` : `Added "${word}".`);
    },
  );

  server.registerTool(
    'vocabulary_remove',
    {
      title: 'Remove a word from the speech vocabulary',
      description: 'When the user asks, removes a word from the speech vocabulary.',
      inputSchema: { word: z.string().describe('The word to remove, spelled as in the vocabulary') },
    },
    async (input) => {
      const parsed = removeInput.safeParse(input);
      if (!parsed.success) return failed('Give the word to remove on one line.');
      return store.removeWord(parsed.data.word)
        ? text(`Removed "${parsed.data.word}".`)
        : failed(`"${parsed.data.word}" is not in the vocabulary.`);
    },
  );
}

function describe(entry: VocabularyWord): string {
  const parts = [entry.word];
  if (entry.readings.length > 0) parts.push(`readings: ${entry.readings.join(', ')}`);
  if (entry.mistakes.length > 0) parts.push(`mistakes: ${entry.mistakes.join(', ')}`);
  return parts.join(' | ');
}

function text(message: string) {
  return { content: [{ type: 'text' as const, text: message }] };
}

function failed(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}
