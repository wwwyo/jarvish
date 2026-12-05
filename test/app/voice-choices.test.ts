import { describe, expect, it } from 'vitest';

import { engineFor, forLanguage, knows, picks, type VoiceModel, type VoiceSettings } from '../../app/voice-choices.ts';

const model = (id: string, installed: boolean): VoiceModel => ({
  id,
  name: id,
  engine: 'speech-cpp',
  languages: null,
  accuracy: 4,
  speed: 3,
  diskMb: 656,
  downloadMb: 656,
  license: '',
  system: false,
  unavailable: null,
  installed,
  downloaded: null,
  error: null,
});

const settings = (installed: boolean): VoiceSettings => ({
  models: [model('haas-ja-v1.0', installed)],
  engines: [{ id: 'say', name: 'macOS', languages: null, model: null }],
  model: 'haas-ja-v1.0',
  engine: 'say',
  voice: 'Samantha',
});

describe('voice choices', () => {
  it('knows a language when the menu lists it or lists none', () => {
    expect(knows(null, 'ja')).toBe(true);
    expect(knows(['ja'], 'ja')).toBe(true);
    expect(knows(['ja'], 'en')).toBe(false);
  });

  it('keeps a model only once it is downloaded', () => {
    expect(picks(settings(false), { voice: 'Daniel' })).toEqual({
      model: undefined,
      engine: 'say',
      voice: 'Daniel',
    });
    expect(picks(settings(true), {}).model).toBe('haas-ja-v1.0');
  });

  it('forgets the voice when the engine changes', () => {
    expect(picks(settings(true), { engine: 'irodori-tts', voice: undefined })).toMatchObject({
      engine: 'irodori-tts',
      voice: undefined,
    });
  });

  it('offers only the engines and models that know the language', () => {
    const engines = [
      { id: 'say', name: 'macOS', languages: null, model: null },
      { id: 'qwen3-tts', name: 'Qwen3-TTS', languages: ['en', 'ja'], model: null },
      { id: 'irodori-tts', name: 'Irodori-TTS', languages: ['ja'], model: null },
    ];
    expect(forLanguage(engines, 'ja').map((e) => e.id)).toEqual(['say', 'qwen3-tts', 'irodori-tts']);
    expect(forLanguage(engines, 'en').map((e) => e.id)).toEqual(['say', 'qwen3-tts']);
  });

  it('speaks with the default when the chosen engine does not know the language, keeping the pick', () => {
    const chosen: VoiceSettings = {
      ...settings(true),
      engines: [
        { id: 'say', name: 'macOS', languages: null, model: null },
        { id: 'irodori-tts', name: 'Irodori-TTS', languages: ['ja'], model: null },
      ],
      engine: 'irodori-tts',
    };
    expect(engineFor(chosen, 'ja')?.id).toBe('irodori-tts');
    expect(engineFor(chosen, 'en')?.id).toBe('say');
    expect(chosen.engine).toBe('irodori-tts');
  });
});
