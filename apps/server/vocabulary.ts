import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

export interface VocabularyWord {
  word: string;
  reading?: string;
}

export interface VocabularyStore {
  words(): VocabularyWord[];
  setWord(entry: VocabularyWord): void;
  removeWord(word: string): boolean;
}

export const MAX_WORDS = 200;
const MAX_WORD = 40;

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
  reading: oneLine(MAX_WORD).regex(KANA, 'kana').optional(),
});
const removeInput = z.object({ word: oneLine(MAX_WORD) });

export type NotKept = 'bad-word' | 'full';

export function keepWord(store: VocabularyStore, input: unknown): 'added' | 'fixed' | NotKept {
  const parsed = setInput.safeParse(input);
  if (!parsed.success) return 'bad-word';
  const { word, reading } = parsed.data;
  const known = store.words().some((entry) => entry.word === word);
  if (!known && store.words().length >= MAX_WORDS) return 'full';
  store.setWord(reading === undefined || reading === word ? { word } : { word, reading });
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
        reading: z.string().optional().describe('The one right way to say it, in kana'),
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
          `Give the word and its reading as one line of 1 to ${MAX_WORD} characters each, the reading in hiragana or katakana only.`,
        );
      }
      if (kept === 'full') {
        return failed(
          `The vocabulary holds up to ${MAX_WORDS} words. Remove words that are no longer needed before adding one.`,
        );
      }
      const word = String((input as { word: string }).word).trim();
      return text(kept === 'fixed' ? `Replaced the entry for "${word}" with the one given.` : `Added "${word}".`);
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
  return entry.reading === undefined ? entry.word : `${entry.word} | reading: ${entry.reading}`;
}

function text(message: string) {
  return { content: [{ type: 'text' as const, text: message }] };
}

function failed(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}
