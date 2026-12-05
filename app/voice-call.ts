import type { LiveEvent } from '../wrapper/events.ts';
import type { VoiceNow } from '../wrapper/voice-calls.ts';
import {
  engineFor,
  forLanguage,
  listVoices,
  picks,
  pickVoice,
  readVoiceSettings,
  type SpeakingVoice,
  type VoicePicks,
  type VoiceSettings,
} from './voice-choices.ts';

export interface VoiceSide {
  read(language: string): Promise<VoiceSettings>;
  voices(engine: string): Promise<SpeakingVoice[]>;
  pick(choices: VoicePicks): Promise<void>;
}

const NATIVE: VoiceSide = { read: readVoiceSettings, voices: listVoices, pick: pickVoice };

type VoiceCallEvent = Extract<LiveEvent, { type: 'voice-call' }>;

export async function answerVoice(
  event: VoiceCallEvent,
  side: VoiceSide = NATIVE,
): Promise<{ result: VoiceNow } | { error: string }> {
  try {
    const { language } = event;
    let settings = await side.read(language);
    if (event.method === 'pick') {
      const engines = forLanguage(settings.engines, language);
      const engine = event.engine ? engines.find((e) => e.id === event.engine) : engineFor(settings, language);
      if (!engine) return { error: `No engine "${event.engine}" speaks ${language}. Pick one settings_read lists.` };
      if (engine.model && !engine.model.installed) {
        return { error: `${engine.name}'s model is not downloaded. The user downloads it in the settings window.` };
      }
      const voices = (await side.voices(engine.id)).filter((v) => v.language === language);
      const voice = event.voice ? voices.find((v) => v.id === event.voice || v.name === event.voice) : voices[0];
      if (!voice) return { error: `${engine.name} has no voice "${event.voice ?? ''}" in ${language}.` };
      await side.pick(picks(settings, { engine: engine.id, voice: voice.id }));
      settings = await side.read(language);
    }
    return { result: await voiceNow(settings, language, side) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

async function voiceNow(settings: VoiceSettings, language: string, side: VoiceSide): Promise<VoiceNow> {
  const engine = engineFor(settings, language);
  const voices = engine ? (await side.voices(engine.id)).filter((v) => v.language === language) : [];
  const voice = voices.find((v) => v.id === settings.voice) ?? voices[0];
  return {
    engine: engine?.id ?? settings.engine,
    voice: voice?.id ?? null,
    engines: forLanguage(settings.engines, language).map((e) => ({
      id: e.id,
      name: e.name,
      ready: !e.model || e.model.installed,
    })),
    voices: voices.map((v) => ({ id: v.id, name: v.name })),
  };
}
