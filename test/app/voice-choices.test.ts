import { describe, expect, it } from 'vitest';

import {
  downloading,
  type DownloadVoice,
  knows,
  picks,
  readingVoice,
  type VoiceModel,
  type VoiceSettings,
} from '../../app/voice-choices.ts';

const model = (id: string, installed: boolean): VoiceModel => ({
  id,
  name: id,
  engine: 'whisper',
  languages: null,
  accuracy: 4,
  speed: 3,
  diskMb: 1600,
  downloadMb: 1600,
  license: '',
  system: false,
  unavailable: null,
  installed,
  downloaded: null,
  error: null,
});

const settings = (installed: boolean): VoiceSettings => ({
  models: [model('whisper-large-v3-turbo', installed)],
  engines: [{ id: 'say', name: 'macOS', languages: null, localApp: false, downloadsVoices: false }],
  downloadVoices: [],
  model: 'whisper-large-v3-turbo',
  engine: 'say',
  voice: 'Samantha',
});

const voice = (id: string, installed: boolean, downloaded: number | null = null): DownloadVoice => ({
  id,
  name: id,
  license: 'CC BY-SA 4.0',
  downloadMb: 76,
  installed,
  downloaded,
  total: downloaded === null ? null : 76_000_000,
  error: null,
});

describe('voice choices', () => {
  it('reads with the chosen downloaded voice, else the first downloaded', () => {
    const base = { ...settings(true), engine: 'sbv2' };
    const voices = [voice('jvnv-f2', false), voice('jvnv-f1', true), voice('jvnv-m2', true)];
    expect(readingVoice({ ...base, downloadVoices: voices, voice: 'jvnv-m2' })?.id).toBe('jvnv-m2');
    expect(readingVoice({ ...base, downloadVoices: voices, voice: 'jvnv-f2' })?.id).toBe('jvnv-f1');
    expect(readingVoice({ ...base, downloadVoices: [voice('jvnv-f2', false)] })).toBeUndefined();
  });

  it('follows a voice download as it follows a model download', () => {
    expect(downloading(settings(true))).toBe(false);
    expect(downloading({ ...settings(true), downloadVoices: [voice('jvnv-f2', false, 5)] })).toBe(true);
  });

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
    expect(picks(settings(true), {}).model).toBe('whisper-large-v3-turbo');
  });

  it('forgets the voice when the engine changes', () => {
    expect(picks(settings(true), { engine: 'voicevox', voice: undefined })).toMatchObject({
      engine: 'voicevox',
      voice: undefined,
    });
  });
});
