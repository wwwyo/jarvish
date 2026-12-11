import { invoke } from '@tauri-apps/api/core';

import {
  type AppSettingChange,
  type AppSettingKey,
  type AppSettingsNow,
  type AppSettingValues,
} from '../src/app-settings.ts';
import { keepDictationOn, readDictationOn } from './dictation.ts';
import { openSettingsAt } from './settings-open.ts';
import { onStored, store } from './storage.ts';
import { forLanguage, pickVoice, readVoiceSettings } from './voice-choices.ts';

export interface AppSetting<K extends AppSettingKey> {
  read(language: string): Promise<AppSettingValues[K]>;
  write(value: AppSettingValues[K], language: string): Promise<void>;
}

export type AppSettings = { [K in AppSettingKey]: AppSetting<K> };

export const APP_SETTINGS: AppSettings = {
  transcription_model: {
    read: async (language) => (await readVoiceSettings(language)).model,
    write: (model) => pickVoice({ model }),
  },
  dictation: {
    read: async () => readDictationOn(),
    write: async (on) => {
      if (!keepDictationOn(on)) throw new Error('the choice could not be kept');
    },
  },
  start_at_login: {
    read: () => invoke<boolean>('start_at_login'),
    write: async (on) => {
      if ((await invoke<boolean>('set_start_at_login', { on })) !== on) throw new Error('macOS did not take it');
    },
  },
};

const CHANGED_HERE = 'jarvis-setting-changed';

export function settingsChanged(): void {
  store('jarvis.setting-changed', String(Date.now()));
  window.dispatchEvent(new CustomEvent(CHANGED_HERE));
}

export function onSettingsChanged(listener: () => void): () => void {
  const unstored = onStored(['jarvis.setting-changed'], listener);
  window.addEventListener(CHANGED_HERE, listener);
  return () => {
    unstored();
    window.removeEventListener(CHANGED_HERE, listener);
  };
}

export async function writeAppSetting<K extends AppSettingKey>(
  key: K,
  value: AppSettingValues[K],
  language: string,
  side: Pick<AppSide, 'settings' | 'changed'> = NATIVE_SIDE,
): Promise<void> {
  await side.settings[key].write(value, language);
  side.changed();
}

export interface AppSide {
  settings: AppSettings;
  models(language: string): Promise<AppSettingsNow['models']>;
  openHearing(): Promise<void>;
  changed(): void;
}

async function readAll(side: AppSide, language: string): Promise<AppSettingsNow> {
  const [transcription_model, dictation, start_at_login, models] = await Promise.all([
    side.settings.transcription_model.read(language),
    side.settings.dictation.read(language),
    side.settings.start_at_login.read(language),
    side.models(language),
  ]);
  return { values: { transcription_model, dictation, start_at_login }, models };
}

async function writeChange(side: AppSide, change: AppSettingChange, language: string): Promise<void> {
  switch (change.key) {
    case 'transcription_model':
      return writeAppSetting(change.key, change.value, language, side);
    case 'dictation':
      return writeAppSetting(change.key, change.value, language, side);
    case 'start_at_login':
      return writeAppSetting(change.key, change.value, language, side);
  }
}

export async function answerAppSetting(
  side: AppSide,
  language: string,
  change?: AppSettingChange,
): Promise<{ now: AppSettingsNow } | { error: string }> {
  try {
    if (change?.key === 'transcription_model') {
      const model = (await side.models(language)).find((each) => each.id === change.value);
      if (!model) return { error: `No transcription model "${change.value}" hears ${language}.` };
      if (!model.installed) {
        await side.openHearing();
        return {
          error: `${model.name} is not downloaded. The settings window is open on Hearing for the user to download it.`,
        };
      }
    }
    if (change) await writeChange(side, change, language);
    return { now: await readAll(side, language) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export const NATIVE_SIDE: AppSide = {
  settings: APP_SETTINGS,
  models: async (language) =>
    forLanguage((await readVoiceSettings(language)).models, language)
      .filter((model) => model.unavailable === null)
      .map(({ id, name, installed }) => ({ id, name, installed })),
  openHearing: () => openSettingsAt('hearing'),
  changed: settingsChanged,
};
