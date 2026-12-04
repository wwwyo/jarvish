// The voice choices the settings window shows and changes: the speech recognition models (from the hearing
// crate's menu, with their downloads) and the speaking engines and voices (from the speaking crate). The app's
// native side keeps them in the data folder (src-tauri/src/voice.rs). The settings window calls these, and so do the
// first-run steps for the speaking voice (downloads stay in the settings window).
import { invoke } from '@tauri-apps/api/core';

export interface VoiceModel {
  id: string;
  name: string;
  engine: 'whisper' | 'sense-voice' | 'speech-analyzer';
  /** The language codes it knows; null for nearly every language. */
  languages: string[] | null;
  accuracy: number;
  speed: number;
  diskMb: number;
  downloadMb: number;
  license: string;
  /** Built into macOS: nothing to download or remove. */
  system: boolean;
  /** For a model built into macOS: why it cannot be used here. */
  unavailable: 'needs-macos-26' | 'not-on-this-mac' | 'not-in-this-build' | null;
  /** Downloaded; for a model built into macOS, usable here. */
  installed: boolean;
  /** While it downloads: the bytes so far. */
  downloaded: number | null;
  /** Why the last download failed. */
  error: string | null;
}

export interface SpeakingEngine {
  id: string;
  name: string;
  languages: string[] | null;
  /** AivisSpeech or VOICEVOX: an app of its own on this Mac, which must be running. */
  localApp: boolean;
  /** Style-Bert-VITS2: its voices are downloaded here (VoiceSettings.downloadVoices). */
  downloadsVoices: boolean;
}

/** A Style-Bert-VITS2 voice the owner can download. */
export interface DownloadVoice {
  id: string;
  name: string;
  license: string;
  /** What downloading it fetches now (BERT and the dictionary come with the first voice). */
  downloadMb: number;
  installed: boolean;
  /** While it downloads: the bytes so far, and of how many. */
  downloaded: number | null;
  total: number | null;
  error: string | null;
}

export interface VoiceSettings {
  models: VoiceModel[];
  engines: SpeakingEngine[];
  downloadVoices: DownloadVoice[];
  model: string;
  engine: string;
  voice: string | null;
}

export interface SpeakingVoice {
  id: string;
  name: string;
  /** The language it speaks, as a code. */
  language: string;
}

export interface VoicePicks {
  /** Only a downloaded model; left out to keep the default. */
  model?: string;
  engine?: string;
  voice?: string;
}

export function knows(languages: string[] | null, language: string): boolean {
  return languages === null || languages.includes(language);
}

/** What is kept after a change: a model only once it is downloaded, so the default stays until one is. */
export function picks(settings: VoiceSettings, change: VoicePicks): VoicePicks {
  const model = settings.models.find((m) => m.id === settings.model);
  return {
    model: model?.installed ? settings.model : undefined,
    engine: settings.engine,
    voice: settings.voice ?? undefined,
    ...change,
  };
}

/** Something is downloading, so the settings are read again until it ends. */
export function downloading(settings: VoiceSettings): boolean {
  return [...settings.models, ...settings.downloadVoices].some((d) => d.downloaded !== null);
}

/** The downloaded voice that reads: the chosen one, else the first downloaded (as the voice engine picks it). */
export function readingVoice(settings: VoiceSettings): DownloadVoice | undefined {
  const installed = settings.downloadVoices.filter((v) => v.installed);
  return installed.find((v) => v.id === settings.voice) ?? installed[0];
}

export const readVoiceSettings = () => invoke<VoiceSettings>('voice_settings');
export const pickVoice = (choices: VoicePicks) => invoke<void>('voice_pick', { choices });
export const listVoices = (engine: string) => invoke<SpeakingVoice[]>('voice_voices', { engine });
/** A model or a Style-Bert-VITS2 voice, by id. */
export const downloadModel = (id: string) => invoke<void>('voice_download', { id });
export const cancelDownload = (id: string) => invoke<void>('voice_cancel', { id });
export const removeModel = (id: string) => invoke<void>('voice_remove', { id });

/** A short sample read by a voice, as a WAV file. */
export async function sampleVoice(engine: string, voice: string, text: string): Promise<Blob> {
  const wav = await invoke<ArrayBuffer>('voice_sample', { engine, voice, text });
  return new Blob([wav], { type: 'audio/wav' });
}
