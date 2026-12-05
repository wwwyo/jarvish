// Reads the person's words (typed, or heard by the voice) as an answer to an open question. Careful on
// purpose: words that do not clearly pick exactly one option are no answer. They close the question and go on to
// Jarvis as something the person said (Conversations), so a question never holds the talk. A permission is never
// allowed by a guess.
import type { AskField, AskOption, AskRequest } from './events.ts';
import type { Words } from './words/index.ts';

/** Option ids a permission question always has. */
export const ALLOW = 'allow';
export const DENY = 'deny';
/** The third option of a permission question about a tool the owner can let run without asking: allow it now and
 * from now on (「常に許可」). */
export const ALWAYS = 'always';

/** The two options of a permission question, in the owner's language. */
export function permissionOptions(w: Words): AskOption[] {
  return [
    { id: ALLOW, label: w.allow },
    { id: DENY, label: w.deny },
  ];
}

/** A permission question that can also let the tool run without asking from now on: allow, always allow, or not. */
export function alwaysOptions(w: Words): AskOption[] {
  return [
    { id: ALLOW, label: w.allow },
    { id: ALWAYS, label: w.alwaysAllow },
    { id: DENY, label: w.deny },
  ];
}

// Said with a yes (or alone), these pick always over a one-time allow: 「常に許可」「いつもいいよ」「always allow」.
// A no-word still makes the words no answer for it.
const ALWAYS_WORDS = ['常に許可', 'いつも許可', 'ずっと許可', '常に', 'いつも', 'ずっと', 'alwaysallow', 'always'];

// Any no-word in the words makes them no answer for allow: a deny on a near miss costs saying it again, an allow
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
  'して',
  'で',
  'ください',
  'です',
  'よ',
  'ね',
  'please',
];

/** Longer words are someone saying something else, not answering. */
const MAX_ANSWER_LENGTH = 24;

/**
 * The id of the one option the words pick, or null when they pick none or more than one. An option is picked by
 * its label (the words on its button), never by a number. `calls` are the ways the owner calls the assistant
 * (assistant.ts), taken off the front ("Jarvis, allow").
 */
export function pickOption(request: AskRequest, words: string, calls: readonly string[] = []): string | null {
  const said = normalize(words);
  const text = normalize(words, calls);
  if (request.kind !== 'permission') {
    // A whole label is picked however long it is, and before a call is taken off: a label may be a calling.
    const whole = exactLabel(request.options, said) ?? exactLabel(request.options, text);
    if (whole !== undefined) return whole;
  }
  if (!text || text.length > MAX_ANSWER_LENGTH) return null;

  if (request.kind === 'permission') {
    const offersAlways = request.options.some((option) => option.id === ALWAYS);
    // On a card with no 「常に許可」, saying it is still a yes, for this once.
    const answer = offersAlways
      ? (always(text) ?? permission(text))
      : (permission(text) ?? (always(text) === ALWAYS ? ALLOW : null));
    // A no-word is a no even inside a calling phrase: an answer that holds one is never a yes.
    return answer !== DENY && answer !== null && NO_WORDS.some((word) => said.includes(normalize(word)))
      ? null
      : answer;
  }

  return byLabel(request.options, text);
}

function labelled(options: readonly AskOption[]) {
  return options
    .map((option) => ({ id: option.id, label: normalize(option.label) }))
    .filter((option) => option.label.length > 0);
}

/** The option whose whole label the words are, null when more than one is, undefined when none is. */
function exactLabel(options: readonly AskOption[], text: string): string | null | undefined {
  if (!text) return undefined;
  const exact = labelled(options).filter((option) => option.label === text);
  if (exact.length === 0) return undefined;
  return exact.length === 1 ? (exact[0]?.id ?? null) : null;
}

function byLabel(options: readonly AskOption[], text: string): string | null {
  const labels = labelled(options);
  // The words hold a label (「東京でお願い」): the longest one, so 「東京と大阪」 wins over 「東京」.
  const held = labels.filter((option) => text.includes(option.label));
  if (held.length > 0) {
    const longest = Math.max(...held.map((option) => option.label.length));
    const best = held.filter((option) => option.label.length === longest);
    return best.length === 1 ? (best[0]?.id ?? null) : null;
  }
  // The words are part of one label only (「大阪」 for 「大阪にする」).
  const part = text.length >= 2 ? labels.filter((option) => option.label.includes(text)) : [];
  return part.length === 1 ? (part[0]?.id ?? null) : null;
}

/** The question as the voice reads it: a permission as the question alone, a choice with its options. */
export function spokenQuestion(request: AskRequest, w: Words): string {
  const question = request.say ?? request.question;
  // A form is filled in on the card; the voice only says where.
  if (request.fields?.length) return w.spokenForm(question);
  if (request.kind === 'permission') return w.spokenPermission(question);
  return w.spokenOptions(
    question,
    request.options.map((option) => option.label),
  );
}

/** ALWAYS when the words hold an always-word and are otherwise only yes-words and fillers (or nothing). */
function always(text: string): string | null {
  if (NO_WORDS.some((word) => text.includes(normalize(word)))) return null;
  let rest = text;
  let held = false;
  for (const word of ALWAYS_WORDS) {
    const normalized = normalize(word);
    if (rest.includes(normalized)) {
      held = true;
      rest = rest.split(normalized).join('');
    }
  }
  if (!held) return null;
  return rest.length === 0 || onlyYes(rest) || onlyFillers(rest) ? ALWAYS : null;
}

function onlyFillers(text: string): boolean {
  const pieces = FILLERS.map((word) => normalize(word)).sort((a, b) => b.length - a.length);
  let rest = text;
  while (rest.length > 0) {
    const piece = pieces.find((candidate) => rest.startsWith(candidate));
    if (!piece) return false;
    rest = rest.slice(piece.length);
  }
  return true;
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
  const yes = YES_WORDS.map((word) => normalize(word));
  const pieces = [...yes, ...FILLERS.map((word) => normalize(word))].sort((a, b) => b.length - a.length);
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

function normalize(words: string, calls: readonly string[] = []): string {
  const text = words
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s、。，．,.!！?？「」『』"'`〜~…・]/gu, '');
  // The longest call first, so 「ジャービス」 goes whole before a shorter one could.
  const call = calls
    .map((each) => normalize(each))
    .filter((each) => each.length > 0)
    .sort((a, b) => b.length - a.length)
    .find((each) => text.startsWith(each));
  return call ? text.slice(call.length) : text;
}

/**
 * What the model reads when the person spoke instead of answering a question: the step is not taken, and their
 * words are for this turn, so the conversation goes on with them.
 */
export function saidInstead(words: string): string {
  return `The user did not answer this, so it was not done. Instead they said: "${words}". Answer what they said now, in this reply. Ask again later only if the step is still needed.`;
}

/** The longest value a field of a form card takes. */
export const MAX_FIELD_VALUE = 4000;
const NUMBER = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/** What was filled in on a form card, by field id; a field left empty is not in it. */
export type FormValues = Record<string, string>;

/**
 * Whether words can pick this option: on a form card only `deny`, since the rest send values, which are typed and
 * never said.
 */
export function pickedByWords(request: AskRequest, choice: string): boolean {
  return !request.fields?.length || choice === DENY;
}

/**
 * What a click on `choice` sends of the values typed on the card, checked against its fields: each one on one line,
 * a number as a number, a choice among its choices, and every required field filled in. With `deny` nothing is
 * sent. Null when the values do not fit the card, so the click is not taken.
 */
export function formValues(
  request: AskRequest,
  choice: string,
  values: Readonly<Record<string, unknown>> = {},
): FormValues | null {
  const fields = request.fields ?? [];
  const byId = new Map(fields.map((field) => [field.id, field]));
  if (Object.keys(values).some((id) => !byId.has(id))) return null;
  if (choice === DENY) return {};
  const sent: FormValues = {};
  for (const field of fields) {
    const raw = values[field.id];
    if (raw !== undefined && typeof raw !== 'string') return null;
    const value = (raw ?? '').trim();
    if (value === '') {
      if (field.required) return null;
      continue;
    }
    if (!fieldTakes(field, value)) return null;
    sent[field.id] = value;
  }
  return sent;
}

function fieldTakes(field: AskField, value: string): boolean {
  if (value.length > MAX_FIELD_VALUE) return false;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  if (field.type === 'number') return NUMBER.test(value) && Number.isFinite(Number(value));
  if (field.type === 'choice') return (field.choices ?? []).some((option) => option.id === value);
  return true;
}
