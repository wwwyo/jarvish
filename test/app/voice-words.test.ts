import { describe, expect, it } from 'vitest';

import {
  corrected,
  firstPieces,
  katakana,
  MAX_HINT_CHARS,
  normalize,
  plain,
  Quiet,
  readAloud,
  Sentences,
  vocabularyFrom,
  whisperHint,
  type Word,
} from '../../app/voice-words.ts';

describe('quiet mode', () => {
  it('folds width, case, spaces and punctuation', () => {
    expect(normalize('Ｓｈｕｔ up!')).toBe('shutup');
    expect(normalize('黙って。')).toBe('黙って');
    expect(normalize('ジャービス、')).toBe('ジャービス');
  });

  it('goes quiet on a short stop phrase and comes back when called', () => {
    const quiet = new Quiet();
    expect(quiet.hear('今日の天気は？')).toBe('pass');
    expect(quiet.hear('黙って')).toBe('quiet');
    expect(quiet.quiet).toBe(true);
    expect(quiet.hear('明日の予定は？')).toBe('ignore');
    expect(quiet.hear('ジャービス、明日の予定は？')).toBe('wake');
    expect(quiet.quiet).toBe(false);
    expect(quiet.hear('Be quiet.')).toBe('quiet');
    expect(quiet.hear('Jarvis, are you there?')).toBe('wake');
  });

  it('lets the stop phrase win over the name, and ignores it inside a longer sentence', () => {
    const quiet = new Quiet();
    expect(quiet.hear('ジャービス、黙って')).toBe('quiet');
    expect(new Quiet().hear('Jarvis, be quiet.')).toBe('quiet');
    const other = new Quiet();
    expect(other.hear('黙ってたら先生にすごく怒られた話')).toBe('pass');
    expect(other.hear('')).toBe('pass');
  });
});

const words: Word[] = [
  { word: '風土記', readings: ['ふどき', '不動機'] },
  { word: 'Jarvis', readings: ['じゃーびす'] },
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
          { word: 'A' },
        ],
      }),
    ).toEqual([
      { word: '風土記', readings: ['ふどき'] },
      { word: 'A', readings: [] },
    ]);
    expect(vocabularyFrom(null)).toEqual([]);
    expect(vocabularyFrom({ words: 'no' })).toEqual([]);
  });

  it('writes the word wherever another way of it stands, katakana too', () => {
    expect(katakana('ふどき')).toBe('フドキ');
    expect(corrected('ふどきとフドキと不動機', words)).toBe('風土記と風土記と風土記');
    expect(corrected('ジャービスに聞いて', [{ word: 'Jarvis', readings: ['じゃーびす'] }])).toBe('Jarvisに聞いて');
    expect(corrected('nothing here', [])).toBe('nothing here');
  });

  it('gives Whisper the words, cut to fit', () => {
    expect(whisperHint(words)).toBe('風土記、Jarvis。');
    expect(whisperHint([])).toBe('');
    const many = Array.from({ length: 100 }, (_, i) => ({ word: `word${i}`, readings: [] }));
    const hint = whisperHint(many);
    expect(hint.length).toBeLessThanOrEqual(MAX_HINT_CHARS);
    expect(hint.endsWith('。')).toBe(true);
  });

  it('reads a word by its kana reading', () => {
    expect(readAloud('風土記を読む', words)).toBe('ふどきを読む');
    expect(readAloud('Jarvis here', words)).toBe('じゃーびす here');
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
