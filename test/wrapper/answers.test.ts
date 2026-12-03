import { describe, expect, it } from 'vitest';

import {
  ALLOW,
  ALWAYS,
  alwaysOptions,
  DENY,
  permissionOptions,
  pickOption,
  retryMessage,
  spokenQuestion,
} from '../../wrapper/answers.ts';
import type { AskRequest } from '../../wrapper/events.ts';
import { en, ja } from '../../wrapper/words/index.ts';

const PERMISSION: AskRequest = {
  kind: 'permission',
  question: 'ファイルを消します。いいですか？',
  options: permissionOptions(ja),
};
const CITIES: AskRequest = {
  kind: 'question',
  question: 'どこに泊まりますか？',
  options: [
    { id: 'tokyo', label: '東京' },
    { id: 'osaka', label: '大阪' },
    { id: 'both', label: '東京と大阪' },
  ],
};

const CALLS = ['ジャービス', 'Jarvis'];

const MCP_TOOL: AskRequest = {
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
    const days: AskRequest = {
      kind: 'question',
      question: 'Which day?',
      options: [
        { id: 'fri', label: 'Friday' },
        { id: 'sat', label: 'Saturday' },
      ],
    };
    expect(pickOption(days, 'Friday', ['Friday'])).toBe('fri');
    expect(pickOption(days, 'Friday, Saturday', ['Friday'])).toBe('sat');
    const config: AskRequest = {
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
    'いいです', // yes, or no thanks
    'いや、いいよ', // no and yes at once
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
    expect(spokenQuestion(CITIES, ja)).toBe('どこに泊まりますか？東京、大阪、東京と大阪から選んでください。');
    expect(spokenQuestion(CITIES, en)).toBe('どこに泊まりますか？ Say 東京, 大阪 or 東京と大阪.');
    expect(retryMessage(PERMISSION, ja)).toBe('すみません、聞き取れませんでした。進めてもいいですか？');
    expect(retryMessage(CITIES, ja)).toBe('すみません、聞き取れませんでした。東京、大阪、東京と大阪、どれにしますか？');
  });

  it('says it in English when the owner picked English', () => {
    const english = { ...PERMISSION, question: en.ask('Delete a file') };
    expect(spokenQuestion(english, en)).toBe('Can I delete a file?');
    expect(retryMessage(CITIES, en)).toBe("Sorry, I didn't catch that. Which one: 東京, 大阪 or 東京と大阪?");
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
