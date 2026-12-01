// The words Jarvis should hear right: names and terms speech recognition gets wrong ("風土記" heard as "不動機").
// They are fixed where the words come in, not later in what Jarvis remembers: the voice hands them to Whisper as
// a hint before it transcribes, then writes the word wherever the transcript has its reading (ふどき) or one of the
// ways it was misheard (不動機), and reads it aloud by its reading. The owner keeps the list by asking Jarvis,
// through the tools here; the voice reads it from the wrapper. Nothing else fills or reads it.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as v from 'valibot';
import { z } from 'zod';

export interface VocabularyWord {
  word: string;
  /** How the word is read, in kana: a transcript with it gets the word, and the voice reads the word so. */
  reading: string | null;
  /** How speech recognition has written it wrongly; a transcript with any of these gets the word. */
  heardAs: string[];
}

/** Where the words are kept (the wrapper's Store). */
export interface VocabularyStore {
  words(): VocabularyWord[];
  setWord(word: string, reading: string | null, heardAs: string[]): void;
  removeWord(word: string): boolean;
}

/** Whisper's hint holds about 220 tokens; more words than this would be cut anyway. */
export const MAX_WORDS = 200;
const MAX_WORD = 40;
const MAX_READING = 80;
const MAX_HEARD_AS = 10;

const oneLine = (max: number) =>
  v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(max), v.regex(/^[^\r\n\t]*$/, 'one line'));
const setInput = v.object({
  word: oneLine(MAX_WORD),
  reading: v.optional(v.nullable(oneLine(MAX_READING))),
  heard_as: v.optional(v.pipe(v.array(oneLine(MAX_WORD)), v.maxLength(MAX_HEARD_AS))),
});
const removeInput = v.object({ word: oneLine(MAX_WORD) });

export function registerVocabularyTools(server: McpServer, store: VocabularyStore): void {
  server.registerTool(
    'vocabulary_list',
    {
      title: '聞き取りの単語帳を見る',
      description:
        '聞き取りの単語帳（声を文字にするときに正しく聞き取ってほしい名前や言葉）を一覧する。言葉（読み）［聞き間違い］の形で並ぶ。',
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
      description: `持ち主に頼まれたら、聞き取りの単語帳に言葉を足すか、すでにある言葉を直す（直すときは読みと聞き間違いも全部渡す。渡さないものは消える）。word は正しい書き方（例: 風土記）。reading は読み（かな、例: ふどき）で、聞き取った文にこの読みがあれば word に直し、声で読むときもこの読みで読む。heard_as は聞き間違えた書き方（例: 不動機）で、聞き取った文にあれば word に直す。reading と heard_as は省ける。単語帳は ${MAX_WORDS} 語まで。`,
      inputSchema: {
        word: z.string().describe('正しい書き方'),
        reading: z.string().nullable().optional().describe('読み（かな）。省くと読みなし'),
        heard_as: z.array(z.string()).optional().describe(`聞き間違えた書き方（${MAX_HEARD_AS} 個まで）`),
      },
    },
    async (input) => {
      const parsed = v.safeParse(setInput, input);
      if (!parsed.success) {
        return failed(
          `言葉と聞き間違いは 1〜${MAX_WORD} 文字、読みは ${MAX_READING} 文字までの 1 行で。聞き間違いは ${MAX_HEARD_AS} 個まで。`,
        );
      }
      const { word, reading } = parsed.output;
      const heardAs = [...new Set(parsed.output.heard_as ?? [])].filter((spelling) => spelling !== word);
      const known = store.words().some((entry) => entry.word === word);
      if (!known && store.words().length >= MAX_WORDS) {
        return failed(`単語帳は ${MAX_WORDS} 語までです。要らない言葉を消してから足してください。`);
      }
      store.setWord(word, reading ?? null, heardAs);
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
  const reading = entry.reading ? `（${entry.reading}）` : '';
  const heardAs = entry.heardAs.length > 0 ? `［${entry.heardAs.join('、')}］` : '';
  return `${entry.word}${reading}${heardAs}`;
}

function text(message: string) {
  return { content: [{ type: 'text' as const, text: message }] };
}

function failed(message: string) {
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}
