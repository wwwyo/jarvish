import { describe, expect, it } from 'vitest';

import {
  corrected,
  firstPieces,
  katakana,
  MAX_HINT_CHARS,
  plain,
  readAloud,
  recognitionHint,
  Sentences,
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

  it('reads a word by its first reading, never by a mistake', () => {
    expect(readAloud('風土記を読む', words)).toBe('ふどきを読む');
    expect(readAloud('Jarvis here', words)).toBe('ジャービス here');
    expect(readAloud('SQL を書く', [{ word: 'SQL', readings: ['シークェル', 'エスキューエル'], mistakes: [] }])).toBe(
      'シークェル を書く',
    );
    expect(readAloud('不動機', [{ word: '風土記', readings: [], mistakes: ['不動機'] }])).toBe('不動機');
  });

  it('never reads an emoji, unless the vocabulary gives it a reading', () => {
    expect(readAloud('👍', [])).toBe('');
    expect(readAloud('完了です👍🏽', [])).toBe('完了です');
    expect(readAloud('👨‍👩‍👧 家族と🇯🇵へ', [])).toBe(' 家族とへ');
    expect(readAloud('❤️ ありがとう', [])).toBe(' ありがとう');
    expect(readAloud('1️⃣ 最初に', [])).toBe(' 最初に');
    expect(readAloud('🏴󠁧󠁢󠁥󠁮󠁧󠁿', [])).toBe('');
    expect(readAloud('☺︎', [])).toBe('');
    expect(readAloud('いいね👍', [{ word: '👍', readings: ['グッド'], mistakes: [] }])).toBe('いいねグッド');
  });
});

describe('reading an answer aloud', () => {
  it('drops Markdown marks', () => {
    expect(plain('## **Plan** for [today](https://example.com)')).toBe('Plan for today');
    expect(plain('- `npm` run')).toBe('npm run');
    expect(plain('1. first')).toBe('first');
    expect(plain('| a | b |')).toBe('a b');
  });

  it('reads whole sentences as they come', () => {
    const sentences = new Sentences();
    expect(sentences.push('こんにちは。今日')).toEqual(['こんにちは。']);
    expect(sentences.push('は晴れ')).toEqual([]);
    expect(sentences.push('です！明日は')).toEqual(['今日は晴れです！']);
    expect(sentences.flush()).toEqual(['明日は']);
    expect(sentences.push('Hello there. How are')).toEqual(['Hello there.']);
    expect(sentences.push(' you?')).toEqual([]);
    expect(sentences.flush()).toEqual(['How are you?']);
  });

  it('keeps a number with a dot together and ends a line as a sentence', () => {
    const sentences = new Sentences();
    expect(sentences.push('Version 3.5 is out')).toEqual([]);
    expect(sentences.push('\n# Next\n- one')).toEqual(['Version 3.5 is out', 'Next']);
    expect(sentences.flush()).toEqual(['one']);
  });

  it('reads a link by its words and never an address, even one with words right after it', () => {
    expect(plain('[ドキュメント](https://example.com/d)を見て')).toBe('ドキュメントを見て');
    expect(plain('https://example.com/dを開いて')).toBe('を開いて');
    expect(plain('See https://example.com/a. Done')).toBe('See . Done');
  });

  it('keeps a link whole', () => {
    const sentences = new Sentences();
    expect(sentences.push('Read [docs](https://example.com/help?mode=1) now. Then')).toEqual(['Read docs now.']);
  });

  it('reads the first words on their own, cut at a pause', () => {
    expect(firstPieces('こんにちは。')).toEqual(['こんにちは。']);
    expect(firstPieces('はい、明日の予定は午前に会議が二つと、午後に歯医者があります。')).toEqual([
      'はい、明日の予定は午前に会議が二つと、',
      '午後に歯医者があります。',
    ]);
    expect(firstPieces('Sure, the meeting moved to Thursday, at 3,000 feet and 10:30.')).toEqual([
      'Sure, the meeting moved to Thursday,',
      'at 3,000 feet and 10:30.',
    ]);
    const noPause = '明日の予定は午前に会議が二つあって午後は空いています。';
    expect(firstPieces(noPause)).toEqual([noPause]);
    const shortRest = '明日の予定は午前に会議が二つあって、はい。';
    expect(firstPieces(shortRest)).toEqual([shortRest]);
  });

  it('does not read code blocks or table rules', () => {
    const sentences = new Sentences();
    const read = [
      ...sentences.push('Run this:\n```sh\nls -la. rm it.\n```\nDone.\n| a | b |\n|---|---|\n| 1 | 2 |\n'),
      ...sentences.flush(),
    ];
    expect(read).toEqual(['Run this:', 'Done.', 'a b', '1 2']);
  });
});
