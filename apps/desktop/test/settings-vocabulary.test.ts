import { describe, expect, it } from 'vitest';

import { isReading } from '../app/SettingsVocabulary.tsx';

describe('the reading typed for a word', () => {
  it('is the one right way to say it, in kana, or nothing', () => {
    expect(isReading('ふどき')).toBe(true);
    expect(isReading('ナビィ')).toBe(true);
    expect(isReading('')).toBe(true);
    expect(isReading('ふどき、フドキ')).toBe(false);
    expect(isReading('不動機')).toBe(false);
    expect(isReading('あ'.repeat(41))).toBe(false);
  });
});
