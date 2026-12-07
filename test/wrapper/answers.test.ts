import { describe, expect, it } from 'vitest';

import {
  ALLOW,
  ALWAYS,
  alwaysOptions,
  DENY,
  formValues,
  permissionOptions,
  pickedByWords,
  pickOption,
  spokenQuestion,
} from '../../wrapper/answers.ts';
import type { ActionRequest } from '../../wrapper/events.ts';
import { en, ja } from '../../wrapper/words/index.ts';

const PERMISSION: ActionRequest = {
  kind: 'permission',
  question: 'ファイルを消します。いいですか？',
  options: permissionOptions(ja),
};
const CITIES: ActionRequest = {
  kind: 'question',
  question: 'どこに泊まりますか？',
  options: [
    { id: 'tokyo', label: '東京' },
    { id: 'osaka', label: '大阪' },
    { id: 'both', label: '東京と大阪' },
  ],
};

const CALLS = ['ジャービス', 'Jarvis'];

const MCP_TOOL: ActionRequest = {
  kind: 'permission',
  question: 'メモを書きます。いいですか？',
  options: alwaysOptions(ja),
};

describe('reading words as an answer', () => {
  it.each([
    ['常に許可', ALWAYS],
    ['いつも許可して', ALWAYS],
    ['ずっと許可でお願い', ALWAYS],
    ['Always allow', ALWAYS],
    ['許可', ALLOW],
    ['はい', ALLOW],
    ['常に許可はしない', DENY],
    ['いつもはダメ', DENY],
  ])('reads %s on an MCP tool’s card that offers 「常に許可」', (words, choice) => {
    expect(pickOption(MCP_TOOL, words, CALLS)).toBe(choice);
  });

  it.each([
    ['はい', ALWAYS],
    ['常に許可', ALWAYS],
    ['許可しない', DENY],
  ])('reads %s on a card that offers only 「常に許可」 and 「許可しない」', (words, choice) => {
    const onlyAlways: ActionRequest = {
      ...MCP_TOOL,
      options: alwaysOptions(ja).filter((option) => option.id !== ALLOW),
    };
    expect(pickOption(onlyAlways, words, CALLS)).toBe(choice);
  });

  it('never reads 「常に」 on a card that does not offer it', () => {
    expect(pickOption(PERMISSION, '常に許可', CALLS)).toBe(ALLOW);
  });

  it.each([
    ['許可', ALLOW],
    ['ジャービス、許可します。', ALLOW],
    ['はい、お願い', ALLOW],
    ['OK', ALLOW],
    ['うん、いいよ', ALLOW],
    ['それでお願いします', ALLOW],
    ['許可はしない', DENY],
    ['許可できない', DENY],
    ['許可したくない', DENY],
    ['ちょっと待って', DENY],
    ['許可しない', DENY],
    ['やめて', DENY],
    ['ううん', DENY],
    ['ダメ！', DENY],
  ])('reads %s on a permission question', (words, choice) => {
    expect(pickOption(PERMISSION, words, CALLS)).toBe(choice);
  });

  it('takes the way the owner calls the assistant off the front, whatever they named it', () => {
    expect(pickOption(PERMISSION, 'フライデー、許可します', ['フライデー', 'Friday'])).toBe(ALLOW);
    expect(pickOption(CITIES, 'Friday, 大阪', ['フライデー', 'Friday'])).toBe('osaka');
    expect(pickOption(PERMISSION, 'フライデー、許可します')).toBeNull();
  });

  it('never lets a calling phrase turn a no into a yes', () => {
    const calls = ["Don't", 'Jarvis'];
    expect(pickOption(PERMISSION, "Don't allow", calls)).not.toBe(ALLOW);
    expect(pickOption(PERMISSION, 'Jarvis, allow', calls)).toBe(ALLOW);
  });

  it('picks a whole label even when it is a calling phrase or a long one', () => {
    const days: ActionRequest = {
      kind: 'question',
      question: 'Which day?',
      options: [
        { id: 'fri', label: 'Friday' },
        { id: 'sat', label: 'Saturday' },
      ],
    };
    expect(pickOption(days, 'Friday', ['Friday'])).toBe('fri');
    expect(pickOption(days, 'Friday, Saturday', ['Friday'])).toBe('sat');
    const config: ActionRequest = {
      kind: 'question',
      question: 'Which setup?',
      options: [
        { id: 'current', label: 'Use the current configuration' },
        { id: 'new', label: 'Start over' },
      ],
    };
    expect(pickOption(config, 'Use the current configuration.', CALLS)).toBe('current');
    expect(pickOption(config, 'Jarvis, use the current configuration', CALLS)).toBe('current');
  });

  it('never picks by a number: the owner says the words on the button', () => {
    expect(pickOption(PERMISSION, '1')).toBeNull();
    expect(pickOption(CITIES, '3番')).toBeNull();
    expect(pickOption(CITIES, 'the second one')).toBeNull();
  });

  it.each([
    'いいです',
    'いや、いいよ',
    'うーん',
    'うんざり',
    'はいはい、それより天気',
    '',
    'それより今日の天気を教えてくれますか、あと明日の予定も',
  ])('gives up on %s rather than guess', (words) => {
    expect(pickOption(PERMISSION, words)).toBeNull();
  });

  it('picks an option by its label, preferring the longest one held', () => {
    expect(pickOption(CITIES, '東京')).toBe('tokyo');
    expect(pickOption(CITIES, '大阪でお願い')).toBe('osaka');
    expect(pickOption(CITIES, '東京と大阪で')).toBe('both');
    expect(pickOption(CITIES, '名古屋')).toBeNull();
  });

  it('asks as a person would, reading a choice by the words on its buttons', () => {
    expect(spokenQuestion(PERMISSION, ja)).toBe('ファイルを消します。いいですか？');
    expect(spokenQuestion(CITIES, ja)).toBe('どこに泊まりますか？東京、大阪、東京と大阪、どれにしますか？');
    expect(spokenQuestion(CITIES, en)).toBe('どこに泊まりますか？ 東京, 大阪 or 東京と大阪?');
  });

  it('says it in English when the owner picked English', () => {
    const english = { ...PERMISSION, question: en.ask('Delete a file') };
    expect(spokenQuestion(english, en)).toBe('Can I delete a file?');
    expect(permissionOptions(en).map((option) => option.label)).toEqual(['Allow', "Don't allow"]);
  });

  it('hears an answer said in English', () => {
    expect(pickOption(PERMISSION, 'Yes, go ahead')).toBe(ALLOW);
    expect(pickOption(PERMISSION, 'Allow')).toBe(ALLOW);
    expect(pickOption(PERMISSION, "Don't allow")).toBe(DENY);
    expect(pickOption(PERMISSION, 'No, wait')).toBe(DENY);
    expect(pickOption(PERMISSION, 'Yes, no')).toBeNull();
  });
});

describe('a form on the card', () => {
  const FORM: ActionRequest = {
    kind: 'question',
    question: 'Notion の鍵を入れてください。',
    options: [
      { id: 'send', label: '送る' },
      { id: DENY, label: '断る' },
    ],
    fields: [
      { id: 'TOKEN', label: 'TOKEN', type: 'secret', required: true },
      { id: 'seats', label: '席', type: 'number' },
      {
        id: 'plan',
        label: 'プラン',
        type: 'choice',
        choices: [
          { id: 'c0', label: '無料' },
          { id: 'c1', label: 'プロ' },
        ],
      },
    ],
  };

  it('takes what was filled in only when the required fields are and each fits its type', () => {
    expect(formValues(FORM, 'send', { TOKEN: ' k ', seats: '2', plan: 'c1' })).toEqual({
      TOKEN: 'k',
      seats: '2',
      plan: 'c1',
    });
    expect(formValues(FORM, 'send', { seats: '2' })).toBeNull();
    expect(formValues(FORM, 'send', { TOKEN: 'k', seats: 'two' })).toBeNull();
    expect(formValues(FORM, 'send', { TOKEN: 'k', plan: 'c9' })).toBeNull();
    expect(formValues(FORM, 'send', { TOKEN: 'a\u0000b' })).toBeNull();
    expect(formValues(FORM, 'send', { TOKEN: 'k', other: 'x' })).toBeNull();
    expect(formValues(FORM, DENY, {})).toEqual({});
  });

  it('lets words only turn it down, and says to fill it in on the card', () => {
    expect(pickedByWords(FORM, 'send')).toBe(false);
    expect(pickedByWords(FORM, DENY)).toBe(true);
    expect(pickedByWords(PERMISSION, ALLOW)).toBe(true);
    expect(spokenQuestion(FORM, ja)).toBe('Notion の鍵を入れてください。カードに入力してください。');
    expect(spokenQuestion(FORM, en)).toContain('Fill it in on the card.');
  });
});
