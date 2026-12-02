import { describe, expect, it } from 'vitest';
import { en } from '../../app/i18n/en.ts';
import { DEFAULT_LANGUAGE, LANGUAGES, messagesFor, storedLanguage } from '../../app/i18n/index.ts';
import { ja } from '../../app/i18n/ja.ts';

const kept = (value: string | null) => ({ getItem: () => value });

describe('the app’s languages', () => {
  it('is English until the owner picks another', () => {
    expect(DEFAULT_LANGUAGE).toBe('en');
    expect(storedLanguage(kept(null))).toBe('en');
    expect(storedLanguage(kept('fr'))).toBe('en');
    expect(storedLanguage(kept('ja'))).toBe('ja');
    expect(
      storedLanguage({
        getItem: () => {
          throw new Error('blocked');
        },
      }),
    ).toBe('en');
    expect(storedLanguage(undefined)).toBe('en');
  });

  it('has every word in every language', () => {
    for (const language of Object.keys(LANGUAGES) as (keyof typeof LANGUAGES)[]) {
      const words = messagesFor(language);
      expect(Object.keys(words).sort()).toEqual(Object.keys(en).sort());
      for (const [key, word] of Object.entries(words)) {
        if (typeof word === 'string') expect(word.trim(), `${language}.${key}`).not.toBe('');
        else expect(typeof word, `${language}.${key}`).toBe('function');
      }
    }
  });

  it('puts counts and names into the words', () => {
    expect(en.shownElsewhere(1)).toBe('Shown in the other window');
    expect(en.shownElsewhere(3)).toBe('Shown 3 things in the other window');
    expect(ja.shownElsewhere(3)).toBe('別ウィンドウに 3 つ出しました');
    expect(en.steps(1)).toBe('1 step · ');
    expect(en.changeFailed(500)).toBe('That did not work (HTTP 500).');
  });
});
