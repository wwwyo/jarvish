import { dictationKeyFrom, type HeldKey } from '@meow/shared/dictation-key.ts';
import type { Word } from '@meow/shared/transcription-eval.ts';

export { katakana, type Word } from '@meow/shared/transcription-eval.ts';

export const MAX_HINT_CHARS = 1000;

export function vocabularyFrom(body: unknown): Word[] {
  const words = (body as { words?: unknown } | null)?.words;
  if (!Array.isArray(words)) return [];
  return words.flatMap((item) => {
    const { word, readings } = (item ?? {}) as { word?: unknown; readings?: unknown };
    if (typeof word !== 'string' || word === '') return [];
    return [{ word, readings: strings(readings) }];
  });
}

function strings(list: unknown): string[] {
  return Array.isArray(list) ? list.filter((each): each is string => typeof each === 'string' && each !== '') : [];
}

export function heardWords(words: Word[], calling = ''): { hint: string; unheard: string[] } {
  const clean = (text: string) => text.trim() !== '' && !/[=,\r\n]/u.test(text);
  const named = clean(calling) ? [{ word: calling, readings: [] }] : [];
  let hint = '';
  const unheard: string[] = [];
  let full = false;
  for (const entry of [...named, ...words]) {
    if (full || !clean(entry.word)) {
      unheard.push(entry.word);
      continue;
    }
    const ways = [...new Set(entry.readings.map((r) => r.trim()))].filter((r) => clean(r) && r !== entry.word.trim());
    const line = ways.length > 0 ? `${entry.word.trim()}=${ways.join(',')}` : entry.word.trim();
    const next = hint ? `${hint}\n${line}` : line;
    if (next.length > MAX_HINT_CHARS) {
      full = true;
      unheard.push(entry.word);
    } else hint = next;
  }
  return { hint, unheard };
}

export function recognitionHint(words: Word[], calling = ''): string {
  return heardWords(words, calling).hint;
}

export type HeardRoute = '/vocabulary' | '/settings';

export async function readHeard(
  get: (route: HeardRoute) => Promise<Response | null>,
): Promise<{ hint: string; dictation: boolean; dictationKey: HeldKey[] } | null> {
  const [vocabulary, settings] = await Promise.all([get('/vocabulary'), get('/settings')]);
  if (!vocabulary?.ok) return null;
  const words = vocabularyFrom(await vocabulary.json());
  const saved = (settings?.ok ? await settings.json().catch(() => null) : null) as {
    assistant?: { calling?: unknown };
    dictation?: unknown;
    dictation_key?: unknown;
  } | null;
  const calling = saved?.assistant?.calling;
  return {
    hint: recognitionHint(words, typeof calling === 'string' ? calling : ''),
    dictation: saved?.dictation !== false,
    dictationKey: dictationKeyFrom(saved?.dictation_key),
  };
}
