import { describe, expect, it } from 'vitest';

import {
  heardWords,
  katakana,
  MAX_HINT_CHARS,
  readHeard,
  recognitionHint,
  vocabularyFrom,
  type Word,
} from '../../app/voice-words.ts';

const words: Word[] = [
  { word: '風土記', readings: ['ふどき'] },
  { word: 'Jarvis', readings: ['ジャービス', 'じゃーびす'] },
];

describe('the vocabulary', () => {
  it('reads the wrapper’s list and leaves out what is not a word', () => {
    expect(
      vocabularyFrom({
        words: [
          { word: '風土記', readings: ['ふどき', 3, ''] },
          { word: '' },
          null,
          { readings: ['x'] },
          { word: 'A', readings: 'no' },
        ],
      }),
    ).toEqual([
      { word: '風土記', readings: ['ふどき'] },
      { word: 'A', readings: [] },
    ]);
    expect(vocabularyFrom(null)).toEqual([]);
    expect(vocabularyFrom({ words: 'no' })).toEqual([]);
  });

  it('turns hiragana into katakana', () => {
    expect(katakana('ふどき')).toBe('フドキ');
  });

  it('gives the recognizer the words with their readings, a line each, cut to fit', () => {
    expect(recognitionHint(words)).toBe('風土記=ふどき\nJarvis=ジャービス,じゃーびす');
    expect(recognitionHint([])).toBe('');
    expect(
      recognitionHint([
        { word: 'A,B', readings: ['x'] },
        { word: 'C', readings: ['c=d', 'しー', 'しー', 'C', ' ', 'シー'] },
      ]),
    ).toBe('C=しー,シー');
    const many = Array.from({ length: 200 }, (_, i) => ({ word: `word${i}`, readings: [] }));
    const hint = recognitionHint(many);
    expect(hint.length).toBeLessThanOrEqual(MAX_HINT_CHARS);
    expect(hint.split('\n').at(-1)).toMatch(/^word\d+$/);
  });

  it('names the words the recognizer is not given, after the calling has its place', () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ word: `word${i}`, readings: [] }));
    const { hint, unheard } = heardWords(many, 'Nova');
    expect(hint.startsWith('Nova\nword0\n')).toBe(true);
    expect(unheard.length).toBeGreaterThan(0);
    expect(unheard.at(-1)).toBe('word199');
    expect(hint.split('\n').length - 1 + unheard.length).toBe(200);
    expect(heardWords(words).unheard).toEqual([]);
    expect(heardWords([{ word: 'ACME, Inc.', readings: [] }, ...words]).unheard).toEqual(['ACME, Inc.']);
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
    expect(heard).toEqual({ hint: 'Nova', dictation: true, dictationKey: ['AltRight'] });
  });

  it('follows the dictation switch kept in the settings', async () => {
    const heard = await readHeard(async (route) =>
      Response.json(route === '/vocabulary' ? { words: [] } : { dictation: false }),
    );
    expect(heard?.dictation).toBe(false);
  });

  it('keeps the vocabulary when the settings cannot be read, and nothing when the vocabulary cannot', async () => {
    const vocabulary = { words: [{ word: '風土記', readings: ['ふどき'] }] };
    expect(await readHeard(async (route) => (route === '/vocabulary' ? Response.json(vocabulary) : null))).toEqual({
      hint: '風土記=ふどき',
      dictation: true,
      dictationKey: ['AltRight'],
    });
    expect(await readHeard(async () => null)).toBeNull();
  });
});
