import { describe, expect, it } from 'vitest';

import {
  corrected,
  katakana,
  MAX_HINT_CHARS,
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
