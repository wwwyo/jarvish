export const APP_SETTING_KEYS = ['transcription_model', 'dictation', 'start_at_login'] as const;

export type AppSettingKey = (typeof APP_SETTING_KEYS)[number];

export interface AppSettingValues {
  transcription_model: string;
  dictation: boolean;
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

export type AppCall = { method: 'read' } | { method: 'set'; setting: AppSettingChange };

export type AppAnswer = { now: AppSettingsNow } | { error: string };
