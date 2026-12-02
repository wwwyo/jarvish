// The words Jarvis should hear right: names and terms speech recognition gets wrong ("風土記" heard as "不動機").
// Each has its one right spelling and any number of other ways it comes out: readings (ふどき, フドキ), other
// spellings and mishearings (不動機), kept in one list. They are fixed where the words come in, not later in
// what Jarvis remembers: the voice hands the words to Whisper as a hint before it transcribes, writes the word
// wherever a transcript has one of its other ways, and reads the word aloud by the first of them that is in kana.
// The owner keeps the list by asking Jarvis, through the tools here; the voice reads it from the wrapper.
// Nothing else fills or reads it.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as v from 'valibot';
import { z } from 'zod';

export interface VocabularyWord {
  /** The right spelling. */
  word: string;
  /**
   * The other ways it comes out: readings, other spellings, mishearings, all alike. A transcript with any of them
   * gets the word, and the voice reads the word by the first one in kana.
   */
  readings: string[];
}

/** Where the words are kept (the wrapper's Store). */
export interface VocabularyStore {
  words(): VocabularyWord[];
  setWord(word: string, readings: string[]): void;
  removeWord(word: string): boolean;
}

/** Whisper's hint holds about 220 tokens; more words than this would be cut anyway. */
export const MAX_WORDS = 200;
const MAX_WORD = 40;
const MAX_READINGS = 20;

const oneLine = (max: number) =>
  v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(max), v.regex(/^[^\r\n\t]*$/, 'one line'));
const setInput = v.object({
  word: oneLine(MAX_WORD),
  readings: v.optional(v.pipe(v.array(oneLine(MAX_WORD)), v.maxLength(MAX_READINGS))),
});
const removeInput = v.object({ word: oneLine(MAX_WORD) });

export function registerVocabularyTools(server: McpServer, store: VocabularyStore): void {
  server.registerTool(
    'vocabulary_list',
    {
      title: 'List the speech vocabulary',
      description:
        'Lists the speech vocabulary (names and words that speech-to-text should get right), each as its right spelling [readings, other spellings, mishearings].',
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
      description: `When the user asks, adds a word to the speech vocabulary or fixes one already there (when fixing, pass every reading again: the ones not passed are dropped). word is the right spelling (e.g. 風土記). readings lists the other ways the word comes out, without telling readings, other spellings and mishearings apart (e.g. ふどき, フドキ, 不動機). Any of them in what was heard is replaced by word, and when spoken the word is read as the first kana one in the list. Up to ${MAX_READINGS} readings; they may be left out. The vocabulary holds up to ${MAX_WORDS} words.`,
      inputSchema: {
        word: z.string().describe('The right spelling'),
        readings: z
          .array(z.string())
          .optional()
          .describe(`Readings, other spellings and mishearings, not told apart (up to ${MAX_READINGS})`),
      },
    },
    async (input) => {
      const parsed = v.safeParse(setInput, input);
      if (!parsed.success) {
        return failed(
          `Give the word and each reading as one line of 1 to ${MAX_WORD} characters, and at most ${MAX_READINGS} readings.`,
        );
      }
      const { word } = parsed.output;
      const readings = [...new Set(parsed.output.readings ?? [])].filter((reading) => reading !== word);
      const known = store.words().some((entry) => entry.word === word);
      if (!known && store.words().length >= MAX_WORDS) {
        return failed(
          `The vocabulary holds up to ${MAX_WORDS} words. Remove words that are no longer needed before adding one.`,
        );
      }
      store.setWord(word, readings);
      return text(known ? `Fixed "${word}".` : `Added "${word}".`);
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
      const parsed = v.safeParse(removeInput, input);
      if (!parsed.success) return failed('Give the word to remove on one line.');
      return store.removeWord(parsed.output.word)
        ? text(`Removed "${parsed.output.word}".`)
        : failed(`"${parsed.output.word}" is not in the vocabulary.`);
    },
  );
}

function describe(entry: VocabularyWord): string {
  return entry.readings.length > 0 ? `${entry.word} [${entry.readings.join(', ')}]` : entry.word;
}

function text(message: string) {
  return { content: [{ type: 'text' as const, text: message }] };
}

function failed(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}
