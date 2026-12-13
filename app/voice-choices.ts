import { invoke } from '@tauri-apps/api/core';

export interface VoiceModel {
  id: string;
  name: string;
  engine: 'speech-analyzer' | 'speech-cpp' | 'fluid-audio';
  languages: string[] | null;
  accuracy: number;
  speed: number;
  diskMb: number;
  downloadMb: number;
  license: string;
  system: boolean;
  unavailable: 'needs-macos-26' | 'not-on-this-mac' | 'not-in-this-build' | null;
  installed: boolean;
  downloaded: number | null;
  error: string | null;
}

export interface VoiceSettings {
  models: VoiceModel[];
  model: string;
}

export interface VoicePicks {
  model?: string;
}

export function knows(languages: string[] | null, language: string): boolean {
  return languages === null || languages.includes(language);
}

export function forLanguage<T extends { languages: string[] | null }>(items: T[], language: string): T[] {
  return items.filter((item) => knows(item.languages, language));
}

export const readVoiceSettings = (language: string) => invoke<VoiceSettings>('voice_settings', { language });
export const pickVoice = (choices: VoicePicks) => invoke<void>('voice_pick', { choices });
export const downloadModel = (id: string) => invoke<void>('voice_download', { id });
export const cancelDownload = (id: string) => invoke<void>('voice_cancel', { id });
export const removeModel = (id: string, language: string) => invoke<void>('voice_remove', { id, language });
