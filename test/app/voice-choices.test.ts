import { describe, expect, it } from 'vitest';

import { forLanguage, knows, type VoiceModel } from '../../app/voice-choices.ts';

const model = (id: string, languages: string[] | null): VoiceModel => ({
  id,
  name: id,
  engine: 'speech-cpp',
  languages,
  accuracy: 4,
  speed: 3,
  diskMb: 656,
  downloadMb: 656,
  license: '',
  system: false,
  unavailable: null,
  installed: true,
  downloaded: null,
  error: null,
});

describe('voice choices', () => {
  it('knows a language when the menu lists it or lists none', () => {
    expect(knows(null, 'ja')).toBe(true);
    expect(knows(['ja'], 'ja')).toBe(true);
    expect(knows(['ja'], 'en')).toBe(false);
  });

  it('offers only the models that know the language', () => {
    const models = [model('system', null), model('parakeet', ['en']), model('haas-ja-v1.0', ['ja'])];
    expect(forLanguage(models, 'ja').map((m) => m.id)).toEqual(['system', 'haas-ja-v1.0']);
    expect(forLanguage(models, 'en').map((m) => m.id)).toEqual(['system', 'parakeet']);
  });
});
