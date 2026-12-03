import { describe, expect, it } from 'vitest';

import { en } from '../../app/i18n/en.ts';
import { DEFAULT_LANGUAGE, LANGUAGES, messagesFor, named, storedLanguage, storedName } from '../../app/i18n/index.ts';
import { ja } from '../../app/i18n/ja.ts';

const kept = (value: string | null) => ({ getItem: () => value });

describe('the app’s languages', () => {
  it('keeps the wrapper’s language, or follows the web view’s until it has one', () => {
    expect(DEFAULT_LANGUAGE).toBe('en');
    expect(storedLanguage(kept('ja'), ['en-US'])).toBe('ja');
    expect(storedLanguage(kept('en'), ['ja-JP'])).toBe('en');
    expect(storedLanguage(kept(null), ['ja-JP', 'en-US'])).toBe('ja');
    expect(storedLanguage(kept('fr'), ['fr-FR', 'ja-JP'])).toBe('ja');
    expect(storedLanguage(kept(null), ['fr-FR', 'de-DE'])).toBe('en');
    expect(storedLanguage(kept(null), [])).toBe('en');
    expect(
      storedLanguage(
        {
          getItem: () => {
            throw new Error('blocked');
          },
        },
        ['ja'],
      ),
    ).toBe('ja');
    expect(storedLanguage(undefined, ['en-GB'])).toBe('en');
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
    expect(en.steps(1)).toBe('1 step');
    expect(en.changeFailed(500)).toBe('That did not work (HTTP 500).');
  });

  it('calls the assistant by the name the owner gave, but keeps the app’s own name where macOS shows it', () => {
    const words = named(ja, 'Friday');
    expect(words.panelTitle).toBe('Friday');
    expect(words.settingsTitle).toBe('Friday の設定');
    expect(words.speakingSample).toBe('こんにちは、Friday です。こんな声で話します。');
    expect(words.guideMicPrompt).toBe(ja.guideMicPrompt);
    expect(words.accessLoginFailed).toBe(ja.accessLoginFailed);
    expect(named(en, 'Friday').onboardingAgentOther('Pi')).toBe(
      'Friday runs on Pi here, which is set up outside the app.',
    );
    expect(named(en, 'Jarvis')).toBe(en);
    // The Japanese spelling of the name is the assistant too; what a message is given stays as given.
    expect(words.voiceUnreachable).toBe('Fridayにつながりませんでした。');
    expect(named(en, 'Friday').commandsRemove('Jarvis')).toBe('Remove “Jarvis”');
    expect(named(en, 'A$&B').panelTitle).toBe('A$&B');
    expect(storedName(kept('Friday'))).toBe('Friday');
    expect(storedName(kept(null))).toBe('Jarvis');
  });
});
