import { describe, expect, it } from 'vitest';

import {
  heardWords,
  katakana,
  MAX_HINT_CHARS,
  readHeard,
  recognitionHint,
  vocabularyFrom,
  type Word,
} from '../app/voice-words.ts';

const words: Word[] = [
  { word: '風土記', reading: 'ふどき' },
  { word: 'Navie', reading: 'ナビィ' },
];

describe('the vocabulary', () => {
  it('reads the wrapper’s list and leaves out what is not a word', () => {
    expect(
      vocabularyFrom({
        words: [
          { word: '風土記', reading: 'ふどき' },
          { word: '' },
          null,
          { reading: 'x' },
          { word: 'A', reading: 3 },
          { word: 'B', reading: '' },
        ],
      }),
    ).toEqual([{ word: '風土記', reading: 'ふどき' }, { word: 'A' }, { word: 'B' }]);
    expect(vocabularyFrom(null)).toEqual([]);
    expect(vocabularyFrom({ words: 'no' })).toEqual([]);
  });

  it('turns hiragana into katakana', () => {
    expect(katakana('ふどき')).toBe('フドキ');
  });

  it('gives the recognizer each word with its reading, a line each, cut to fit', () => {
    expect(recognitionHint(words)).toBe('風土記=ふどき\nNavie=ナビィ');
    expect(recognitionHint([])).toBe('');
    expect(
      recognitionHint([
        { word: 'A,B', reading: 'x' },
        { word: 'C', reading: 'c=d' },
        { word: 'D', reading: ' でぃー ' },
        { word: 'E', reading: 'E' },
      ]),
    ).toBe('C\nD=でぃー\nE');
    const many = Array.from({ length: 200 }, (_, i) => ({ word: `word${i}` }));
    const hint = recognitionHint(many);
    expect(hint.length).toBeLessThanOrEqual(MAX_HINT_CHARS);
    expect(hint.split('\n').at(-1)).toMatch(/^word\d+$/);
  });

  it('names the words the recognizer is not given, after the calling has its place', () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ word: `word${i}` }));
    const { hint, unheard } = heardWords(many, 'Nova');
    expect(hint.startsWith('Nova\nword0\n')).toBe(true);
    expect(unheard.length).toBeGreaterThan(0);
    expect(unheard.at(-1)).toBe('word199');
    expect(hint.split('\n').length - 1 + unheard.length).toBe(200);
    expect(heardWords(words).unheard).toEqual([]);
    expect(heardWords([{ word: 'ACME, Inc.' }, ...words]).unheard).toEqual(['ACME, Inc.']);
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
    expect(heard).toEqual({ hint: 'Nova' });
  });

  it('keeps the vocabulary when the settings cannot be read, and nothing when the vocabulary cannot', async () => {
    const vocabulary = { words: [{ word: '風土記', reading: 'ふどき' }] };
    expect(await readHeard(async (route) => (route === '/vocabulary' ? Response.json(vocabulary) : null))).toEqual({
      hint: '風土記=ふどき',
    });
    expect(await readHeard(async () => null)).toBeNull();
  });
});
