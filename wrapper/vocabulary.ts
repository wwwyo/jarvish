import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { katakana } from '../src/transcription-eval.ts';

export interface VocabularyWord {
  word: string;
  readings: string[];
}

export interface VocabularyStore {
  words(): VocabularyWord[];
  setWord(word: string, readings: string[]): void;
  removeWord(word: string): boolean;
}

export const MAX_WORDS = 200;
const MAX_WORD = 40;
export const MAX_WAYS = 20;

const KANA = /^[ぁ-ゖァ-ヺー・]+$/u;

export function isKana(text: string): boolean {
  return KANA.test(text);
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
  readings: z.array(oneLine(MAX_WORD).regex(KANA, 'kana')).max(MAX_WAYS).optional(),
});
const removeInput = z.object({ word: oneLine(MAX_WORD) });

export type NotKept = 'bad-word' | 'full';

export function keepWord(store: VocabularyStore, input: unknown): 'added' | 'fixed' | NotKept {
  const parsed = setInput.safeParse(input);
  if (!parsed.success) return 'bad-word';
  const { word } = parsed.data;
  const readings = [...new Set(parsed.data.readings ?? [])].filter((reading) => reading !== word);
  const known = store.words().some((entry) => entry.word === word);
  if (!known && store.words().length >= MAX_WORDS) return 'full';
  store.setWord(word, readings);
  return known ? 'fixed' : 'added';
}

const renameInput = setInput.extend({ was: oneLine(MAX_WORD) });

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

export function dropWord(store: VocabularyStore, input: unknown): boolean {
  const parsed = removeInput.safeParse(input);
  return parsed.success && store.removeWord(parsed.data.word);
}

export function registerVocabularyTools(server: McpServer, store: VocabularyStore): void {
  server.registerTool(
    'vocabulary_list',
    {
      title: 'List the speech vocabulary',
      description: 'Lists the words speech-to-text should get right.',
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
      description: 'Adds a word speech-to-text should get right, or replaces the entry for it.',
      inputSchema: {
        word: z.string().describe('The right spelling'),
        readings: z.array(z.string()).optional().describe('How it is said, in kana, when not as written'),
        was: z.string().optional().describe('The word it replaces, to rename one'),
      },
    },
    async (input) => {
      const kept = input.was === undefined ? keepWord(store, input) : renameWord(store, input);
      if (kept === 'no-such-word') return failed(`"${input.was?.trim()}" is not in the vocabulary.`);
      if (kept === 'taken') return failed(`"${input.word.trim()}" is in the vocabulary already.`);
      if (kept === 'renamed') return text(`Renamed "${input.was?.trim()}" to "${input.word.trim()}".`);
      if (kept === 'bad-word') {
        return failed(
          `Give the word and each reading as one line of 1 to ${MAX_WORD} characters, each reading in hiragana or katakana only, and at most ${MAX_WAYS} readings.`,
        );
      }
      if (kept === 'full') {
        return failed(
          `The vocabulary holds up to ${MAX_WORDS} words. Remove words that are no longer needed before adding one.`,
        );
      }
      const word = String((input as { word: string }).word).trim();
      return text(kept === 'fixed' ? `Fixed "${word}": its readings are now only the ones given.` : `Added "${word}".`);
    },
  );

  server.registerTool(
    'vocabulary_remove',
    {
      title: 'Remove a word from the speech vocabulary',
      description: 'Removes a word from the speech vocabulary.',
      inputSchema: { word: z.string() },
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
  return entry.readings.length > 0 ? `${entry.word} | readings: ${entry.readings.join(', ')}` : entry.word;
}

export function heardWordsNote(text: string, words: readonly VocabularyWord[]): string | null {
  const heard = katakana(text);
  const meant = words.filter((entry) => entry.readings.some((reading) => heard.includes(katakana(reading))));
  if (meant.length === 0) return null;
  const said = meant.map(
    (entry) => `${JSON.stringify(entry.word)} is said ${entry.readings.map((r) => JSON.stringify(r)).join(' or ')}`,
  );
  return `[Jarvis] Speech recognition wrote these words. In the user's vocabulary, ${said.join('; ')}. Where the sound and the context fit, the user meant that word.`;
}

export function spelledAsWords(text: string, words: readonly VocabularyWord[]): string {
  const all = words.flatMap((entry) =>
    [...new Set(entry.readings.map(katakana))].map((reading) => ({ reading, word: entry.word })),
  );
  const ways = all
    .filter((way) => way.reading !== '' && all.filter((other) => other.reading === way.reading).length === 1)
    .toSorted((a, b) => b.reading.length - a.reading.length);
  let spelled = text;
  for (const { reading, word } of ways) {
    let from = 0;
    for (;;) {
      const at = katakana(spelled).indexOf(reading, from);
      if (at < 0) break;
      spelled = `${spelled.slice(0, at)}${word}${spelled.slice(at + reading.length)}`;
      from = at + word.length;
    }
  }
  return spelled;
}

function text(message: string) {
  return { content: [{ type: 'text' as const, text: message }] };
}

function failed(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}
