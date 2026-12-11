import { describe, expect, it } from 'vitest';

import { answerAppSetting, type AppSide } from '../../app/settings.ts';
import type { AppSettingValues } from '../../src/app-settings.ts';

function fakeSide(start: Partial<AppSettingValues> = {}) {
  const values: AppSettingValues = {
    transcription_model: 'parakeet',
    dictation: true,
    start_at_login: false,
    ...start,
  };
  const seen = { changed: 0, openedHearing: 0 };
  let refuse: string | null = null;
  const kept = <K extends keyof AppSettingValues>(key: K) => ({
    read: async () => values[key],
    write: async (value: AppSettingValues[K]) => {
      if (refuse) throw new Error(refuse);
      values[key] = value;
    },
  });
  const side: AppSide = {
    settings: {
      transcription_model: kept('transcription_model'),
      dictation: kept('dictation'),
      start_at_login: kept('start_at_login'),
    },
    models: async (language) =>
      language === 'ja'
        ? [
            { id: 'parakeet', name: 'Parakeet', installed: true },
            { id: 'haas', name: 'Haas', installed: false },
          ]
        : [{ id: 'parakeet', name: 'Parakeet', installed: true }],
    openHearing: async () => void (seen.openedHearing += 1),
    changed: () => void (seen.changed += 1),
  };
  return { side, values, seen, refuseWith: (why: string) => void (refuse = why) };
}

describe("the panel's answer to Jarvis about the settings kept in the app", () => {
  it('reads every app setting with the models for the language', async () => {
    const { side } = fakeSide();
    expect(await answerAppSetting(side, 'ja')).toEqual({
      now: {
        values: { transcription_model: 'parakeet', dictation: true, start_at_login: false },
        models: [
          { id: 'parakeet', name: 'Parakeet', installed: true },
          { id: 'haas', name: 'Haas', installed: false },
        ],
      },
    });
  });

  it('changes a setting, tells the other windows, and answers with what is kept now', async () => {
    const { side, seen } = fakeSide();
    const answer = await answerAppSetting(side, 'ja', { key: 'dictation', value: false });
    expect(answer).toMatchObject({ now: { values: { dictation: false } } });
    expect(seen.changed).toBe(1);
  });

  it('opens the settings window on Hearing for a model that is not downloaded, and changes nothing', async () => {
    const { side, values, seen } = fakeSide();
    const answer = await answerAppSetting(side, 'ja', { key: 'transcription_model', value: 'haas' });
    expect(answer).toEqual({
      error: 'Haas is not downloaded. The settings window is open on Hearing for the user to download it.',
    });
    expect(seen.openedHearing).toBe(1);
    expect(values.transcription_model).toBe('parakeet');
    expect(seen.changed).toBe(0);
  });

  it('refuses a model that does not hear the language', async () => {
    const { side } = fakeSide();
    expect(await answerAppSetting(side, 'en', { key: 'transcription_model', value: 'haas' })).toEqual({
      error: 'No transcription model "haas" hears en.',
    });
  });

  it('passes on why the app could not keep it', async () => {
    const { side, seen, refuseWith } = fakeSide();
    refuseWith('opening at login works only from the installed Jarvis.app');
    expect(await answerAppSetting(side, 'ja', { key: 'start_at_login', value: true })).toEqual({
      error: 'opening at login works only from the installed Jarvis.app',
    });
    expect(seen.changed).toBe(0);
  });
});
