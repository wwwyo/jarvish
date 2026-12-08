import type { ActionField, ActionOption, ActionRequest } from './events.ts';
import type { Words } from './words/index.ts';

export const ALLOW = 'allow';
export const DENY = 'deny';
export const ALWAYS = 'always';

export function permissionOptions(w: Words): ActionOption[] {
  return [
    { id: ALLOW, label: w.allow },
    { id: DENY, label: w.deny },
  ];
}

export function alwaysOptions(w: Words): ActionOption[] {
  return [
    { id: ALLOW, label: w.allow },
    { id: ALWAYS, label: w.alwaysAllow },
    { id: DENY, label: w.deny },
  ];
}

const ALWAYS_WORDS = ['常に許可', 'いつも許可', 'ずっと許可', '常に', 'いつも', 'ずっと', 'alwaysallow', 'always'];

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

const MAX_ANSWER_LENGTH = 24;

export function pickOption(request: ActionRequest, words: string, calls: readonly string[] = []): string | null {
  const said = normalize(words);
  const text = normalize(words, calls);
  if (request.kind !== 'permission') {
    const whole = exactLabel(request.options, said) ?? exactLabel(request.options, text);
    if (whole !== undefined) return whole;
  }
  if (!text || text.length > MAX_ANSWER_LENGTH) return null;

  if (request.kind === 'permission') {
    const offersAlways = request.options.some((option) => option.id === ALWAYS);
    const onlyAlways = offersAlways && !request.options.some((option) => option.id === ALLOW);
    const picked = offersAlways
      ? (always(text) ?? permission(text))
      : (permission(text) ?? (always(text) === ALWAYS ? ALLOW : null));
    const answer = onlyAlways && picked === ALLOW ? ALWAYS : picked;
    return answer !== DENY && answer !== null && NO_WORDS.some((word) => said.includes(normalize(word)))
      ? null
      : answer;
  }

  return byLabel(request.options, text);
}

function labelled(options: readonly ActionOption[]) {
  return options
    .map((option) => ({ id: option.id, label: normalize(option.label) }))
    .filter((option) => option.label.length > 0);
}

function exactLabel(options: readonly ActionOption[], text: string): string | null | undefined {
  if (!text) return undefined;
  const exact = labelled(options).filter((option) => option.label === text);
  if (exact.length === 0) return undefined;
  return exact.length === 1 ? (exact[0]?.id ?? null) : null;
}

function byLabel(options: readonly ActionOption[], text: string): string | null {
  const labels = labelled(options);
  const held = labels.filter((option) => text.includes(option.label));
  if (held.length > 0) {
    const longest = Math.max(...held.map((option) => option.label.length));
    const best = held.filter((option) => option.label.length === longest);
    return best.length === 1 ? (best[0]?.id ?? null) : null;
  }
  const part = text.length >= 2 ? labels.filter((option) => option.label.includes(text)) : [];
  return part.length === 1 ? (part[0]?.id ?? null) : null;
}

export function spokenQuestion(request: ActionRequest, w: Words): string {
  const question = request.say ?? request.question;
  if (request.fields?.length) return w.spokenForm(question);
  if (request.kind === 'permission') return w.spokenPermission(question);
  return w.spokenOptions(
    question,
    request.options.map((option) => option.label),
  );
}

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
  if (no) return onlyYes(rest) ? null : DENY;
  return onlyYes(text) ? ALLOW : null;
}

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
  const call = calls
    .map((each) => normalize(each))
    .filter((each) => each.length > 0)
    .sort((a, b) => b.length - a.length)
    .find((each) => text.startsWith(each));
  return call ? text.slice(call.length) : text;
}

export const MAX_FIELD_VALUE = 4000;
const NUMBER = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export type FormValues = Record<string, string>;

export function pickedByWords(request: ActionRequest, choice: string): boolean {
  return !request.fields?.length || choice === DENY;
}

export function formValues(
  request: ActionRequest,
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

function fieldTakes(field: ActionField, value: string): boolean {
  if (value.length > MAX_FIELD_VALUE) return false;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  if (field.type === 'number') return NUMBER.test(value) && Number.isFinite(Number(value));
  if (field.type === 'choice') return (field.choices ?? []).some((option) => option.id === value);
  return true;
}
