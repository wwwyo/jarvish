// The voice choices the settings window shows and changes: the speech recognition models (from the hearing
// crate's menu, with their downloads) and the speaking engines and voices (from the speaking crate). The app's
// native side keeps them in the data folder (src-tauri/src/voice.rs). The settings window calls these, and so do the
// first-run steps for the speaking voice (downloads stay in the settings window). A speech.cpp engine's model is
// downloaded the same way as a transcription model.
import { invoke } from '@tauri-apps/api/core';

export interface VoiceModel {
  id: string;
  name: string;
  engine: 'speech-analyzer' | 'speech-cpp';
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
  /** A speech.cpp engine (Qwen3-TTS, Irodori-TTS): its model, downloaded before it speaks. */
  model: EngineModel | null;
}

/** The model a speech.cpp engine speaks with. Downloaded, removed and cancelled by its id, as a transcription model is. */
export interface EngineModel {
  id: string;
  downloadMb: number;
  license: string;
  installed: boolean;
  /** While it downloads: the bytes so far. */
  downloaded: number | null;
  /** Why the last download failed. */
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

/** Only the models or engines that know `language`: the settings window offers no others. */
export function forLanguage<T extends { languages: string[] | null }>(items: T[], language: string): T[] {
  return items.filter((item) => knows(item.languages, language));
}

/**
 * The engine Jarvis speaks `language` with, as the voice engine picks it: the chosen one when it knows the
 * language, else the default. The owner's pick is kept, so it comes back when they switch back to its language.
 */
export function engineFor(settings: VoiceSettings, language: string): SpeakingEngine | undefined {
  return settings.engines.find((e) => e.id === settings.engine && knows(e.languages, language)) ?? settings.engines[0];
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

/** The choices, with the transcription model chosen for `language` (each language has its own default). */
export const readVoiceSettings = (language: string) => invoke<VoiceSettings>('voice_settings', { language });
export const pickVoice = (choices: VoicePicks) => invoke<void>('voice_pick', { choices });
export const listVoices = (engine: string) => invoke<SpeakingVoice[]>('voice_voices', { engine });
export const downloadModel = (id: string) => invoke<void>('voice_download', { id });
export const cancelDownload = (id: string) => invoke<void>('voice_cancel', { id });
/** Removes a downloaded model; the one chosen for `language` is kept. */
export const removeModel = (id: string, language: string) => invoke<void>('voice_remove', { id, language });

/** A short sample read by a voice, as a WAV file. */
export async function sampleVoice(engine: string, voice: string, text: string): Promise<Blob> {
  const wav = await invoke<ArrayBuffer>('voice_sample', { engine, voice, text });
  return new Blob([wav], { type: 'audio/wav' });
}
