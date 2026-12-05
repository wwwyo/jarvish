import { describe, expect, it } from 'vitest';

import { answerVoice, type VoiceSide } from '../../app/voice-call.ts';
import type { SpeakingVoice, VoicePicks, VoiceSettings } from '../../app/voice-choices.ts';

function side(installed: boolean) {
  const picked: VoicePicks[] = [];
  let settings: VoiceSettings = {
    models: [],
    engines: [
      { id: 'say', name: 'macOS', languages: null, model: null },
      {
        id: 'irodori-tts',
        name: 'Irodori-TTS',
        languages: ['ja'],
        model: { id: 'irodori', downloadMb: 1, license: '', installed, downloaded: null, error: null },
      },
      { id: 'kokoro', name: 'Kokoro', languages: ['en'], model: null },
    ],
    model: 'haas',
    engine: 'say',
    voice: 'Kyoko',
  };
  const voices: Record<string, SpeakingVoice[]> = {
    say: [
      { id: 'Kyoko', name: 'Kyoko', language: 'ja' },
      { id: 'Otoya', name: 'Otoya', language: 'ja' },
      { id: 'Samantha', name: 'Samantha', language: 'en' },
    ],
    'irodori-tts': [{ id: 'ir-1', name: 'Hana', language: 'ja' }],
  };
  const fake: VoiceSide = {
    read: async () => settings,
    voices: async (engine) => voices[engine] ?? [],
    pick: async (choices) => {
      picked.push(choices);
      settings = { ...settings, engine: choices.engine ?? settings.engine, voice: choices.voice ?? null };
    },
  };
  return { fake, picked };
}

describe('answering a voice tool from the panel', () => {
  it('reads the voice with only what speaks the language', async () => {
    const { fake } = side(true);
    expect(await answerVoice({ type: 'voice-call', callId: 'c', method: 'read', language: 'ja' }, fake)).toEqual({
      result: {
        engine: 'say',
        voice: 'Kyoko',
        engines: [
          { id: 'say', name: 'macOS', ready: true },
          { id: 'irodori-tts', name: 'Irodori-TTS', ready: true },
        ],
        voices: [
          { id: 'Kyoko', name: 'Kyoko' },
          { id: 'Otoya', name: 'Otoya' },
        ],
      },
    });
  });

  it('picks an engine with its first voice, or a voice by its name', async () => {
    const { fake, picked } = side(true);
    const engine = await answerVoice(
      { type: 'voice-call', callId: 'c', method: 'pick', language: 'ja', engine: 'irodori-tts' },
      fake,
    );
    expect(picked.at(-1)).toMatchObject({ engine: 'irodori-tts', voice: 'ir-1' });
    expect(engine).toMatchObject({ result: { engine: 'irodori-tts', voice: 'ir-1' } });
    await answerVoice(
      { type: 'voice-call', callId: 'c', method: 'pick', language: 'ja', engine: 'say', voice: 'Otoya' },
      fake,
    );
    expect(picked.at(-1)).toMatchObject({ engine: 'say', voice: 'Otoya' });
  });

  it('refuses what the language cannot be spoken with, or a model not downloaded, and changes nothing', async () => {
    const { fake, picked } = side(false);
    const call = (engine?: string, voice?: string) =>
      answerVoice({ type: 'voice-call', callId: 'c', method: 'pick', language: 'ja', engine, voice }, fake);
    expect(await call('kokoro')).toHaveProperty('error');
    expect(await call('irodori-tts')).toEqual({
      error: "Irodori-TTS's model is not downloaded. The user downloads it in the settings window.",
    });
    expect(await call('say', 'Samantha')).toHaveProperty('error');
    expect(picked).toEqual([]);
  });
});
