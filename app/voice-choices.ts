import { invoke } from '@tauri-apps/api/core';

export interface VoiceModel {
  id: string;
  name: string;
  engine: 'speech-analyzer' | 'speech-cpp';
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

export interface SpeakingEngine {
  id: string;
  name: string;
  languages: string[] | null;
  model: EngineModel | null;
}

export interface EngineModel {
  id: string;
  downloadMb: number;
  license: string;
  installed: boolean;
  downloaded: number | null;
  error: string | null;
}

export interface VoiceSettings {
  models: VoiceModel[];
  engines: SpeakingEngine[];
  model: string;
  engine: string;
  voice: string | null;
}

export interface SpeakingVoice {
  id: string;
  name: string;
  language: string;
}

export interface VoicePicks {
  model?: string;
  engine?: string;
  voice?: string;
}

export function knows(languages: string[] | null, language: string): boolean {
  return languages === null || languages.includes(language);
}

export function forLanguage<T extends { languages: string[] | null }>(items: T[], language: string): T[] {
  return items.filter((item) => knows(item.languages, language));
}

export function engineFor(settings: VoiceSettings, language: string): SpeakingEngine | undefined {
  return settings.engines.find((e) => e.id === settings.engine && knows(e.languages, language)) ?? settings.engines[0];
}

export function picks(settings: VoiceSettings, change: VoicePicks): VoicePicks {
  const model = settings.models.find((m) => m.id === settings.model);
  return {
    model: model?.installed ? settings.model : undefined,
    engine: settings.engine,
    voice: settings.voice ?? undefined,
    ...change,
  };
}

export const readVoiceSettings = (language: string) => invoke<VoiceSettings>('voice_settings', { language });
export const pickVoice = (choices: VoicePicks) => invoke<void>('voice_pick', { choices });
export const listVoices = (engine: string) => invoke<SpeakingVoice[]>('voice_voices', { engine });
export const downloadModel = (id: string) => invoke<void>('voice_download', { id });
export const cancelDownload = (id: string) => invoke<void>('voice_cancel', { id });
export const removeModel = (id: string, language: string) => invoke<void>('voice_remove', { id, language });

export async function sampleVoice(engine: string, voice: string, text: string): Promise<Blob> {
  const wav = await invoke<ArrayBuffer>('voice_sample', { engine, voice, text });
  return new Blob([wav], { type: 'audio/wav' });
}
