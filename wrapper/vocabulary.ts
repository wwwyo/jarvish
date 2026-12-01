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
      title: '聞き取りの単語帳を見る',
      description:
        '聞き取りの単語帳（声を文字にするときに正しく聞き取ってほしい名前や言葉）を一覧する。正しい書き方［読み方・別の書き方・聞き間違い］の形で並ぶ。',
      inputSchema: {},
    },
    async () => {
      const words = store.words();
      if (words.length === 0) return text('単語帳は空です。');
      return text(words.map(describe).join('\n'));
    },
  );

  server.registerTool(
    'vocabulary_set',
    {
      title: '聞き取りの単語帳に言葉を足す・直す',
      description: `持ち主に頼まれたら、聞き取りの単語帳に言葉を足すか、すでにある言葉を直す（直すときは readings も全部渡す。渡さないものは消える）。word は正しい書き方（例: 風土記）。readings はその言葉の別の出方の一覧で、読み方・別の書き方・聞き間違いを区別せずに並べる（例: ふどき、フドキ、不動機）。聞き取った文にこのどれかがあれば word に直し、声で読むときは一覧の中のかなのものの最初で読む。readings は ${MAX_READINGS} 個まで、省ける。単語帳は ${MAX_WORDS} 語まで。`,
      inputSchema: {
        word: z.string().describe('正しい書き方'),
        readings: z
          .array(z.string())
          .optional()
          .describe(`読み方・別の書き方・聞き間違い（区別しない、${MAX_READINGS} 個まで）`),
      },
    },
    async (input) => {
      const parsed = v.safeParse(setInput, input);
      if (!parsed.success) {
        return failed(`言葉と読み方は 1〜${MAX_WORD} 文字の 1 行で。読み方は ${MAX_READINGS} 個まで。`);
      }
      const { word } = parsed.output;
      const readings = [...new Set(parsed.output.readings ?? [])].filter((reading) => reading !== word);
      const known = store.words().some((entry) => entry.word === word);
      if (!known && store.words().length >= MAX_WORDS) {
        return failed(`単語帳は ${MAX_WORDS} 語までです。要らない言葉を消してから足してください。`);
      }
      store.setWord(word, readings);
      return text(known ? `「${word}」を直しました。` : `「${word}」を足しました。`);
    },
  );

  server.registerTool(
    'vocabulary_remove',
    {
      title: '聞き取りの単語帳から言葉を消す',
      description: '持ち主に頼まれたら、聞き取りの単語帳から言葉を消す。',
      inputSchema: { word: z.string().describe('消す言葉（単語帳にある書き方のまま）') },
    },
    async (input) => {
      const parsed = v.safeParse(removeInput, input);
      if (!parsed.success) return failed('消す言葉を 1 行で。');
      return store.removeWord(parsed.output.word)
        ? text(`「${parsed.output.word}」を消しました。`)
        : failed(`「${parsed.output.word}」は単語帳にありません。`);
    },
  );
}

function describe(entry: VocabularyWord): string {
  return entry.readings.length > 0 ? `${entry.word}［${entry.readings.join('、')}］` : entry.word;
}

function text(message: string) {
  return { content: [{ type: 'text' as const, text: message }] };
}

function failed(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}
