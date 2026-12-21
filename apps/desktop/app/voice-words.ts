import type { Word } from '@navie/shared/transcription-eval.ts';

export { katakana, type Word } from '@navie/shared/transcription-eval.ts';

export const MAX_HINT_CHARS = 1000;

export function vocabularyFrom(body: unknown): Word[] {
  const words = (body as { words?: unknown } | null)?.words;
  if (!Array.isArray(words)) return [];
  return words.flatMap((item) => {
    const { word, reading } = (item ?? {}) as { word?: unknown; reading?: unknown };
    if (typeof word !== 'string' || word === '') return [];
    return [typeof reading === 'string' && reading !== '' ? { word, reading } : { word }];
  });
}

export function heardWords(words: Word[], calling = ''): { hint: string; unheard: string[] } {
  const clean = (text: string) => text.trim() !== '' && !/[=,\r\n]/u.test(text);
  const named: Word[] = clean(calling) ? [{ word: calling }] : [];
  let hint = '';
  const unheard: string[] = [];
  let full = false;
  for (const entry of [...named, ...words]) {
    if (full || !clean(entry.word)) {
      unheard.push(entry.word);
      continue;
    }
    const word = entry.word.trim();
    const reading = entry.reading?.trim() ?? '';
    const line = clean(reading) && reading !== word ? `${word}=${reading}` : word;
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
): Promise<{ hint: string } | null> {
  const [vocabulary, settings] = await Promise.all([get('/vocabulary'), get('/settings')]);
  if (!vocabulary?.ok) return null;
  const words = vocabularyFrom(await vocabulary.json());
  const saved = (settings?.ok ? await settings.json().catch(() => null) : null) as {
    assistant?: { calling?: unknown };
  } | null;
  const calling = saved?.assistant?.calling;
  return {
    hint: recognitionHint(words, typeof calling === 'string' ? calling : ''),
  };
}
