import { describe, expect, it } from 'vitest';

import {
  CommandGate,
  commandsFrom,
  corrected,
  firstPieces,
  katakana,
  MAX_HINT_CHARS,
  normalize,
  plain,
  readAloud,
  recognitionHint,
  Sentences,
  vocabularyFrom,
  type Word,
} from '../../app/voice-words.ts';

describe('the command dictionary', () => {
  it('folds width, case, spaces and punctuation', () => {
    expect(normalize('Ｓｈｕｔ up!')).toBe('shutup');
    expect(normalize('黙って。')).toBe('黙って');
    expect(normalize('ジャービス、')).toBe('ジャービス');
  });

  it('stops on a short stop phrase, with or without the name, and keeps passing the rest', () => {
    const gate = new CommandGate();
    expect(gate.hear('今日の天気は？')).toBe('pass');
    expect(gate.hear('ストップ')).toBe('stop');
    expect(gate.hear('明日の予定は？')).toBe('pass');
    expect(gate.hear('ジャービス、黙って')).toBe('stop');
    expect(gate.hear('Jarvis, be quiet.')).toBe('stop');
  });

  it('starts the conversation over on a short clear phrase', () => {
    const gate = new CommandGate();
    expect(gate.hear('会話をクリア')).toBe('clear');
    expect(gate.hear('ジャービス、新しい会話')).toBe('clear');
    expect(gate.hear('Jarvis, clear the conversation.')).toBe('clear');
    expect(gate.hear('新しい会話の始め方について詳しく説明してくれる？')).toBe('pass');
  });

  it('takes the longest phrase heard, so a stop phrase with a clear phrase inside stays a stop', () => {
    const gate = new CommandGate([
      { phrase: 'クリア', action: 'clear' },
      { phrase: 'クリアはやめて', action: 'stop' },
    ]);
    expect(gate.hear('クリアはやめて')).toBe('stop');
    expect(gate.hear('クリア')).toBe('clear');
  });

  it('ignores a stop phrase inside a longer sentence', () => {
    const gate = new CommandGate();
    expect(gate.hear('黙ってたら先生にすごく怒られた話')).toBe('pass');
    expect(gate.hear('')).toBe('pass');
  });

  it('follows the dictionary the owner keeps, with the assistant called by its new name', () => {
    const gate = new CommandGate();
    gate.use([
      { phrase: 'ちょっと待って', action: 'stop' },
      { phrase: 'フライデー', action: 'call' },
    ]);
    expect(gate.hear('フライデー、ちょっと待って')).toBe('stop');
    expect(gate.hear('ストップ')).toBe('pass');
  });

  it('keeps a stop phrase whole when a calling phrase is inside it, and stops on a long one', () => {
    const gate = new CommandGate([
      { phrase: 'be quiet', action: 'stop' },
      { phrase: 'please stop talking now', action: 'stop' },
      { phrase: 'Be', action: 'call' },
    ]);
    expect(gate.hear('be quiet')).toBe('stop');
    expect(gate.hear('Be, be quiet')).toBe('stop');
    expect(gate.hear('Please stop talking now.')).toBe('stop');
    expect(gate.hear('please stop talking now because I want to tell you about my day')).toBe('pass');
  });

  it('reads the wrapper’s dictionary and leaves out what is not a command', () => {
    expect(
      commandsFrom({
        commands: [
          { phrase: 'ストップ', action: 'stop' },
          { phrase: '', action: 'stop' },
          { phrase: 'x', action: 'sing' },
          { phrase: '会話をクリア', action: 'clear' },
          null,
        ],
      }),
    ).toEqual([
      { phrase: 'ストップ', action: 'stop' },
      { phrase: '会話をクリア', action: 'clear' },
    ]);
    expect(commandsFrom({})).toBeNull();
    expect(commandsFrom(null)).toBeNull();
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

  it('gives the recognizer the words with their other ways, a line each, cut to fit', () => {
    expect(recognitionHint(words)).toBe('風土記=ふどき,不動機\nJarvis=じゃーびす');
    expect(recognitionHint([])).toBe('');
    expect(
      recognitionHint([
        { word: 'A,B', readings: ['x'] },
        { word: 'C', readings: ['c=d', 'しー', 'しー', 'C', ' '] },
      ]),
    ).toBe('C=しー');
    const many = Array.from({ length: 200 }, (_, i) => ({ word: `word${i}`, readings: [] }));
    const hint = recognitionHint(many);
    expect(hint.length).toBeLessThanOrEqual(MAX_HINT_CHARS);
    expect(hint.split('\n').at(-1)).toMatch(/^word\d+$/);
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
