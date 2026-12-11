import type { Word } from '../src/transcription-eval.ts';

export { corrected, katakana, type Word } from '../src/transcription-eval.ts';

export const MAX_HINT_CHARS = 1000;

export function vocabularyFrom(body: unknown): Word[] {
  const words = (body as { words?: unknown } | null)?.words;
  if (!Array.isArray(words)) return [];
  return words.flatMap((item) => {
    const { word, readings, mistakes } = (item ?? {}) as { word?: unknown; readings?: unknown; mistakes?: unknown };
    if (typeof word !== 'string' || word === '') return [];
    return [{ word, readings: strings(readings), mistakes: strings(mistakes) }];
  });
}

function strings(list: unknown): string[] {
  return Array.isArray(list) ? list.filter((each): each is string => typeof each === 'string' && each !== '') : [];
}

export function recognitionHint(words: Word[]): string {
  const clean = (text: string) => text.trim() !== '' && !/[=,\r\n]/u.test(text);
  let hint = '';
  for (const entry of words) {
    if (!clean(entry.word)) continue;
    const ways = [...new Set([...entry.readings, ...entry.mistakes].map((r) => r.trim()))].filter(
      (r) => clean(r) && r !== entry.word.trim(),
    );
    const line = ways.length > 0 ? `${entry.word.trim()}=${ways.join(',')}` : entry.word.trim();
    const next = hint ? `${hint}\n${line}` : line;
    if (next.length > MAX_HINT_CHARS) break;
    hint = next;
  }
  return hint;
}

export type HeardRoute = '/vocabulary' | '/settings';

export async function readHeard(
  get: (route: HeardRoute) => Promise<Response | null>,
): Promise<{ words: Word[]; hint: string; dictation: boolean } | null> {
  const [vocabulary, settings] = await Promise.all([get('/vocabulary'), get('/settings')]);
  if (!vocabulary?.ok) return null;
  const words = vocabularyFrom(await vocabulary.json());
  const saved = (settings?.ok ? await settings.json().catch(() => null) : null) as {
    assistant?: { calling?: unknown };
    dictation?: unknown;
  } | null;
  const calling = saved?.assistant?.calling;
  const named = typeof calling === 'string' && calling !== '';
  return {
    words,
    hint: recognitionHint(named ? [{ word: calling, readings: [], mistakes: [] }, ...words] : words),
    dictation: saved?.dictation !== false,
  };
}
