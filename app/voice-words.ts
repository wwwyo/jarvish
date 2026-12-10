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
