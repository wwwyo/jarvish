import { describe, expect, it } from 'vitest';

import {
  corrected,
  katakana,
  MAX_HINT_CHARS,
  readHeard,
  recognitionHint,
  vocabularyFrom,
  type Word,
} from '../../app/voice-words.ts';

const words: Word[] = [
  { word: '風土記', readings: ['ふどき'], mistakes: ['不動機'] },
  { word: 'Jarvis', readings: ['ジャービス'], mistakes: ['じゃーびす'] },
];

describe('the vocabulary', () => {
  it('reads the wrapper’s list and leaves out what is not a word', () => {
    expect(
      vocabularyFrom({
        words: [
          { word: '風土記', readings: ['ふどき', 3, ''], mistakes: ['不動機', null] },
          { word: '' },
          null,
          { readings: ['x'] },
          { word: 'A', mistakes: 'no' },
        ],
      }),
    ).toEqual([
      { word: '風土記', readings: ['ふどき'], mistakes: ['不動機'] },
      { word: 'A', readings: [], mistakes: [] },
    ]);
    expect(vocabularyFrom(null)).toEqual([]);
    expect(vocabularyFrom({ words: 'no' })).toEqual([]);
  });

  it('writes the word wherever a reading or a mistake of it stands, katakana too', () => {
    expect(katakana('ふどき')).toBe('フドキ');
    expect(corrected('ふどきとフドキと不動機', words)).toBe('風土記と風土記と風土記');
    expect(corrected('ジャービスに聞いて', [{ word: 'Jarvis', readings: [], mistakes: ['じゃーびす'] }])).toBe(
      'Jarvisに聞いて',
    );
    expect(corrected('nothing here', [])).toBe('nothing here');
  });

  it('gives the recognizer the words with their readings and mistakes, a line each, cut to fit', () => {
    expect(recognitionHint(words)).toBe('風土記=ふどき,不動機\nJarvis=ジャービス,じゃーびす');
    expect(recognitionHint([])).toBe('');
    expect(
      recognitionHint([
        { word: 'A,B', readings: ['x'], mistakes: [] },
        { word: 'C', readings: ['c=d', 'しー'], mistakes: ['しー', 'C', ' ', 'シー'] },
      ]),
    ).toBe('C=しー,シー');
    const many = Array.from({ length: 200 }, (_, i) => ({ word: `word${i}`, readings: [], mistakes: [] }));
    const hint = recognitionHint(many);
    expect(hint.length).toBeLessThanOrEqual(MAX_HINT_CHARS);
    expect(hint.split('\n').at(-1)).toMatch(/^word\d+$/);
  });
});

describe('what speech is told to listen for', () => {
  it('puts the calling from the settings before the vocabulary', async () => {
    const asked: string[] = [];
    const heard = await readHeard(async (route) => {
      asked.push(route);
      if (route === '/vocabulary') return Response.json({ words: [] });
      return Response.json({ assistant: { name: 'Nova', calling: 'Nova' }, language: 'en' });
    });
    expect(asked.sort()).toEqual(['/settings', '/vocabulary']);
    expect(heard).toEqual({ words: [], hint: 'Nova', dictation: true });
  });

  it('follows the dictation switch kept in the settings', async () => {
    const heard = await readHeard(async (route) =>
      Response.json(route === '/vocabulary' ? { words: [] } : { dictation: false }),
    );
    expect(heard?.dictation).toBe(false);
  });

  it('keeps the vocabulary when the settings cannot be read, and nothing when the vocabulary cannot', async () => {
    const vocabulary = { words: [{ word: '風土記', readings: ['ふどき'], mistakes: [] }] };
    expect(await readHeard(async (route) => (route === '/vocabulary' ? Response.json(vocabulary) : null))).toEqual({
      words: vocabulary.words,
      hint: '風土記=ふどき',
      dictation: true,
    });
    expect(await readHeard(async () => null)).toBeNull();
  });
});
