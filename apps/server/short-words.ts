const NOISE = new Set([
  'あ',
  'あー',
  'あっ',
  'あの',
  'あのー',
  'え',
  'えー',
  'えっ',
  'えと',
  'えっと',
  'えーと',
  'えーっと',
  'お',
  'おー',
  'ん',
  'んー',
  'うーん',
  'うむ',
  'って',
  'て',
  'と',
  'で',
  'ね',
  'ねえ',
  'まあ',
  'まぁ',
  'その',
  'そのー',
  'なんか',
  'へー',
  'へえ',
  'ふーん',
  'ほう',
  'ほー',
  'なるほど',
  'um',
  'umm',
  'uh',
  'uhh',
  'hmm',
  'hm',
  'er',
  'erm',
  'ah',
  'oh',
  'mm',
  'like',
  'so',
  'well',
]);

const YES = new Set([
  'うん',
  'うんうん',
  'はい',
  'はーい',
  'ええ',
  'そう',
  'そうそう',
  'おけ',
  'おっけー',
  'オッケー',
  'オーケー',
  'いいよ',
  'いいね',
  'お願い',
  'おねがい',
  '了解',
  'りょうかい',
  'ok',
  'okay',
  'yes',
  'yeah',
  'yep',
  'sure',
  'right',
]);

export type ShortWords = 'noise' | 'yes' | null;

export function shortWords(text: string): ShortWords {
  const pieces = text
    .toLowerCase()
    .split(/[\s\p{P}\p{S}]+/u)
    .filter(Boolean);
  if (pieces.length === 0) return 'noise';
  if (pieces.every((piece) => NOISE.has(piece))) return 'noise';
  if (pieces.every((piece) => YES.has(piece) || NOISE.has(piece))) return 'yes';
  const [only, ...rest] = pieces;
  if (only !== undefined && rest.length === 0 && /^[\p{Script=Hiragana}\p{Script=Katakana}a-z]$/u.test(only)) {
    return 'noise';
  }
  return null;
}
