import type { Looked, Seen } from './seen.ts';

export const APP_SETTING_KEYS = ['transcription_model', 'start_at_login'] as const;

export type AppSettingKey = (typeof APP_SETTING_KEYS)[number];

export interface AppSettingValues {
  transcription_model: string;
  start_at_login: boolean;
}

export interface TranscriptionChoice {
  id: string;
  name: string;
  installed: boolean;
}

export interface AppSettingsNow {
  values: AppSettingValues;
  models: TranscriptionChoice[];
}

export type AppSettingChange = { [K in AppSettingKey]: { key: K; value: AppSettingValues[K] } }[AppSettingKey];

export type SettingsCall = { method: 'read' } | { method: 'set'; setting: AppSettingChange };

export type LookCall = { method: 'look'; seen: Seen; image: boolean };

export type AppCall = SettingsCall | LookCall;

export type AppAnswer = { now: AppSettingsNow } | { look: Looked } | { error: string };
