import { describe, expect, it } from 'vitest';

import { ALLOW, DENY, permissionOptions, pickOption, retryMessage, spokenQuestion } from '../../wrapper/answers.ts';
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

describe('reading words as an answer', () => {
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
    ['1', ALLOW],
    ['二番で', DENY],
  ])('reads %s on a permission question', (words, choice) => {
    expect(pickOption(PERMISSION, words)).toBe(choice);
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
    expect(pickOption(CITIES, '3番')).toBe('both');
    expect(pickOption(CITIES, '名古屋')).toBeNull();
  });

  it('says how to answer when asking and asking again', () => {
    expect(spokenQuestion(PERMISSION, ja)).toBe(
      'ファイルを消します。いいですか？「許可」か「やめて」で答えてください。',
    );
    expect(retryMessage(CITIES, ja)).toBe(
      '聞き取れませんでした。1番「東京」、2番「大阪」、3番「東京と大阪」のどれかを言ってください。',
    );
  });

  it('says it in English when the owner picked English', () => {
    const english = { ...PERMISSION, question: en.ask('Delete a file') };
    expect(spokenQuestion(english, en)).toBe('Delete a file. Is that OK? Answer "allow" or "stop".');
    expect(retryMessage(CITIES, en)).toBe('I didn\'t catch that. Say one of: 1, "東京"; 2, "大阪"; 3, "東京と大阪".');
    expect(permissionOptions(en).map((option) => option.label)).toEqual(['Allow', "Don't allow"]);
  });

  it('hears an answer said in English', () => {
    expect(pickOption(PERMISSION, 'Yes, go ahead')).toBe(ALLOW);
    expect(pickOption(PERMISSION, 'Allow')).toBe(ALLOW);
    expect(pickOption(PERMISSION, "Don't allow")).toBe(DENY);
    expect(pickOption(PERMISSION, 'No, wait')).toBe(DENY);
    expect(pickOption(PERMISSION, 'Yes, no')).toBeNull();
    expect(pickOption(CITIES, 'the second one')).toBe('osaka');
  });
});
