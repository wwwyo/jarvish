// Reads the person's words (typed, or heard by the voice) as an answer to an open question. Careful on
// purpose: words that do not clearly pick exactly one option are no answer, and the question is asked again.
// A permission is never allowed by a guess.
import type { AskOption, AskRequest } from './events.ts';
import type { Words } from './words/index.ts';

/** Option ids a permission question always has. */
export const ALLOW = 'allow';
export const DENY = 'deny';

/** The two options of a permission question, in the owner's language. */
export function permissionOptions(w: Words): AskOption[] {
  return [
    { id: ALLOW, label: w.allow },
    { id: DENY, label: w.deny },
  ];
}

// Any no-word in the words makes them no answer for allow: a deny on a near miss costs a retry, an allow
// cannot be taken back. 「ない」「ません」 catch the negative forms (許可はしない, 許可できない, したくない).
// 「いいです」 is left out on purpose: it means both yes and no thanks. A label (「許可しない」, "don't allow") comes
// first, so the yes-word inside it is taken out with it.
const NO_WORDS = [
  '許可しない',
  '許可しません',
  'dontallow',
  'donotallow',
  'ない',
  'ません',
  '待って',
  'まって',
  'しないで',
  'やめて',
  'やめる',
  'やめ',
  '止めて',
  'とめて',
  'だめ',
  'ダメ',
  'いいえ',
  'ううん',
  'いや',
  'キャンセル',
  'ストップ',
  'ノー',
  'no',
  'dont',
  'wait',
  'cancel',
  'stop',
  'deny',
];
// A yes counts only when the words are nothing but yes-words and fillers (「うん、いいよ」「それでお願いします」),
// never because a yes-word sits inside something longer (「うんざり」).
const YES_WORDS = [
  '許可する',
  '許可します',
  '許可',
  'いいよ',
  'いいですよ',
  'はい',
  'うん',
  'どうぞ',
  'お願い',
  'おねがい',
  '進めて',
  'すすめて',
  'やって',
  'オッケー',
  'オーケー',
  'ok',
  'okay',
  'yes',
  'yeah',
  'yep',
  'sure',
  'goahead',
  'doit',
  'allow',
];
const FILLERS = [
  'えっと',
  'ええと',
  'じゃあ',
  'じゃ',
  'それで',
  'あー',
  'ああ',
  'します',
  'ください',
  'です',
  'よ',
  'ね',
  'please',
];

// The n-th option by number: 「1」「一番」「いち」「最初」.
const ORDINALS: readonly (readonly string[])[] = [
  [
    '1',
    '一',
    'いち',
    '一番',
    'いちばん',
    '最初',
    '1番',
    '1つ目',
    '一つ目',
    'ひとつめ',
    'one',
    'first',
    'firstone',
    'thefirstone',
  ],
  [
    '2',
    '二',
    'に',
    '二番',
    'にばん',
    '2番',
    '2つ目',
    '二つ目',
    'ふたつめ',
    'two',
    'second',
    'secondone',
    'thesecondone',
  ],
  [
    '3',
    '三',
    'さん',
    '三番',
    'さんばん',
    '3番',
    '3つ目',
    '三つ目',
    'みっつめ',
    'three',
    'third',
    'thirdone',
    'thethirdone',
  ],
  [
    '4',
    '四',
    'よん',
    '四番',
    'よんばん',
    '4番',
    '4つ目',
    '四つ目',
    'よっつめ',
    'four',
    'fourth',
    'fourthone',
    'thefourthone',
  ],
];

/** Longer words are someone saying something else, not answering. */
const MAX_ANSWER_LENGTH = 24;

/** The id of the one option the words pick, or null when they pick none or more than one. */
export function pickOption(request: AskRequest, words: string): string | null {
  const text = normalize(words);
  if (!text || text.length > MAX_ANSWER_LENGTH) return null;

  const byNumber = ordinal(text, request.options.length);
  if (byNumber !== null) return request.options[byNumber]?.id ?? null;

  if (request.kind === 'permission') return permission(text);

  return byLabel(request.options, text);
}

function byLabel(options: readonly AskOption[], text: string): string | null {
  const labelled = options
    .map((option) => ({ id: option.id, label: normalize(option.label) }))
    .filter((option) => option.label.length > 0);
  const exact = labelled.filter((option) => option.label === text);
  if (exact.length > 0) return exact.length === 1 ? (exact[0]?.id ?? null) : null;
  // The words hold a label (「東京でお願い」): the longest one, so 「東京と大阪」 wins over 「東京」.
  const held = labelled.filter((option) => text.includes(option.label));
  if (held.length > 0) {
    const longest = Math.max(...held.map((option) => option.label.length));
    const best = held.filter((option) => option.label.length === longest);
    return best.length === 1 ? (best[0]?.id ?? null) : null;
  }
  // The words are part of one label only (「大阪」 for 「大阪にする」).
  const part = text.length >= 2 ? labelled.filter((option) => option.label.includes(text)) : [];
  return part.length === 1 ? (part[0]?.id ?? null) : null;
}

/** What Jarvis says when the words did not pick an option. */
export function retryMessage(request: AskRequest, w: Words): string {
  if (request.kind === 'permission') return w.retryPermission;
  return w.retryOptions(request.options.map((option) => option.label));
}

/** The question as the voice reads it: a permission as the question alone, a choice with its options. */
export function spokenQuestion(request: AskRequest, w: Words): string {
  const question = request.say ?? request.question;
  if (request.kind === 'permission') return w.spokenPermission(question);
  return w.spokenOptions(
    question,
    request.options.map((option) => option.label),
  );
}

function permission(text: string): string | null {
  let rest = text;
  let no = false;
  for (const word of NO_WORDS) {
    const normalized = normalize(word);
    if (rest.includes(normalized)) {
      no = true;
      rest = rest.split(normalized).join('');
    }
  }
  // 「いや、いいよ」 is no and yes at once; 「許可はしない」 leaves 「許可はし」, which is not a yes.
  if (no) return onlyYes(rest) ? null : DENY;
  return onlyYes(text) ? ALLOW : null;
}

/** Whether the words are made of yes-words and fillers only, with at least one yes-word. */
function onlyYes(text: string): boolean {
  const yes = YES_WORDS.map(normalize);
  const pieces = [...yes, ...FILLERS.map(normalize)].sort((a, b) => b.length - a.length);
  let rest = text;
  let saidYes = false;
  while (rest.length > 0) {
    const piece = pieces.find((candidate) => rest.startsWith(candidate));
    if (!piece) return false;
    if (yes.includes(piece)) saidYes = true;
    rest = rest.slice(piece.length);
  }
  return saidYes;
}

function ordinal(text: string, count: number): number | null {
  // Only when the words are just the number (with 「番」「で」 and the like), so 「2つ目のファイルを消して」 is not one.
  const bare = text.replace(/(番目?|でお願い|で|にして|です|ね|を)$/u, '');
  for (let index = 0; index < Math.min(count, ORDINALS.length); index++) {
    if (ORDINALS[index]?.some((word) => normalize(word) === bare)) return index;
  }
  return null;
}

function normalize(words: string): string {
  return words
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^(ジャービス|じゃーびす|jarvis)[、,]?/u, '')
    .replace(/[\s、。，．,.!！?？「」『』"'`〜~…・]/gu, '');
}
