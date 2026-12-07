import { describe, expect, it } from 'vitest';

import type { Item } from '../../app/conversation.ts';
import {
  captionFrames,
  captionShift,
  lastSentence,
  notchLine,
  type NotchLineInputs,
  oneLine,
  readSoFar,
  spokenIn,
  spokenRange,
  turnsReading,
  unfolded,
} from '../../app/notch-line.ts';

const owner = (text: string): Item => ({ kind: 'user', id: `u ${text}`, text });
const jarvis = (text: string): Item => ({
  kind: 'assistant',
  id: `a ${text}`,
  turnId: 't',
  parts: [{ type: 'text', text }],
  failed: false,
});
const base: NotchLineInputs = { hearing: null, saying: null, orb: 'idle', items: [] };

describe('the line of talk in the closed notch', () => {
  it("shows the owner's words while they talk, before anything else", () => {
    expect(notchLine({ ...base, hearing: '今日の予定は', saying: 'はい。', orb: 'answering' })).toEqual({
      who: 'owner',
      text: '今日の予定は',
      active: true,
    });
  });

  it('carries how far through its sentence the voice is', () => {
    const pace = { from: 0, to: 0.4, ms: 1200, at: 10 };
    expect(notchLine({ ...base, saying: '午後は空いています。', pace })).toEqual({
      who: 'jarvis',
      text: '午後は空いています。',
      active: true,
      pace,
    });
  });

  it('shows what Jarvis reads aloud, even after its turn has ended', () => {
    expect(notchLine({ ...base, saying: '午後は空いています。', items: [owner('予定は'), jarvis('全文')] })).toEqual({
      who: 'jarvis',
      text: '午後は空いています。',
      active: true,
    });
  });

  it("shows Jarvis's newest sentence as it comes in, and before its first words the owner's it answers", () => {
    expect(notchLine({ ...base, orb: 'answering', items: [owner('予定は'), jarvis('はい。午後は空いて')] })).toEqual({
      who: 'jarvis',
      text: '午後は空いて',
      active: false,
    });
    expect(notchLine({ ...base, orb: 'thinking', items: [jarvis('前の返事。'), owner('明日の天気は？')] })).toEqual({
      who: 'owner',
      text: '明日の天気は？',
      active: false,
    });
  });

  it("shows the owner's words with the reaction Jarvis answered them with, also once its turn is over", () => {
    const reacted: Item = { kind: 'user', id: 'u ok', text: 'ok', reaction: '👍' };
    const line = { who: 'owner', text: 'ok', active: false, reaction: '👍' };
    expect(notchLine({ ...base, orb: 'thinking', items: [jarvis('進めますか？'), reacted] })).toEqual(line);
    expect(notchLine({ ...base, reacted: true, items: [jarvis('進めますか？'), reacted] })).toEqual(line);
    expect(notchLine({ ...base, items: [jarvis('進めますか？'), reacted] })).toBeNull();
    expect(notchLine({ ...base, orb: 'offline', reacted: true, items: [reacted] })).toBeNull();
  });

  it('shows nothing while nothing is being said', () => {
    expect(notchLine({ ...base, items: [owner('予定は'), jarvis('空いています。')] })).toBeNull();
    expect(notchLine({ ...base, hearing: '  ', saying: '' })).toBeNull();
    expect(notchLine({ ...base, orb: 'offline', items: [owner('予定は')] })).toBeNull();
  });
});

describe('text on one line', () => {
  it("drops Markdown's marks and line breaks", () => {
    expect(oneLine('**大事**な\n- `bun run test` を\n\n走らせる')).toBe('大事な bun run test を 走らせる');
    expect(oneLine('[ドキュメント](https://example.com/d)を見て')).toBe('ドキュメントを見て');
  });

  it('takes the last sentence, in Japanese or English', () => {
    expect(lastSentence('はい。午後は空いています。\n')).toBe('午後は空いています。');
    expect(lastSentence('Sure. The build passed!')).toBe('The build passed!');
    expect(lastSentence('Version 1.2 is out')).toBe('Version 1.2 is out');
    expect(lastSentence('')).toBe('');
  });
});

describe('the sentence being read aloud, found in the card', () => {
  const mark = (text: string, range: { start: number; end: number } | null) =>
    range ? `${text.slice(0, range.start)}[${text.slice(range.start, range.end)}]${text.slice(range.end)}` : text;

  it("finds the sentence as written, Markdown's marks and line breaks and all, with its stop", () => {
    const text = 'はい。**風土記**は\n古い記録です。続きです。';
    expect(mark(text, spokenRange(text, '風土記は古い記録です。'))).toBe(
      'はい。**[風土記**は\n古い記録です。]続きです。',
    );
    const english = 'Sure. The [build](https://example.com/run/1) passed! Next.';
    expect(mark(english, spokenRange(english, 'The build passed!'))).toBe(
      'Sure. [The [build](https://example.com/run/1) passed!] Next.',
    );
  });

  it('finds a sentence that ends on a link with the link whole, and skips a bare address', () => {
    const text = '[ドキュメント](https://example.com/d)を見てください。次に https://example.com/e を開きます。';
    expect(mark(text, spokenRange(text, 'ドキュメントを見てください。'))).toBe(
      '[[ドキュメント](https://example.com/d)を見てください。]次に https://example.com/e を開きます。',
    );
    const ending = 'Read the [docs](https://example.com/d). Next.';
    expect(mark(ending, spokenRange(ending, 'Read the docs.'))).toBe('[Read the [docs](https://example.com/d).] Next.');
    expect(spokenRange(text, '次に を開きます。')).not.toBeNull();
    const parens = 'See [Foo](https://en.wikipedia.org/wiki/Foo_(bar)_baz) now. Next.';
    expect(mark(parens, spokenRange(parens, 'See Foo now.'))).toBe(
      '[See [Foo](https://en.wikipedia.org/wiki/Foo_(bar)_baz) now.] Next.',
    );
  });

  it('finds a sentence that names a path by the name it was read as', () => {
    const text = 'Codex アプリが `.codex/config.toml` を書き換えています。';
    expect(mark(text, spokenRange(text, 'Codex アプリが config を書き換えています。'))).toBe(
      '[Codex アプリが `.codex/config.toml` を書き換えています。]',
    );
  });

  it('finds a sentence said twice in the place after the last one', () => {
    const text = 'はい。分かりました。はい。';
    expect(spokenRange(text, 'はい。')).toEqual({ start: 0, end: 3 });
    expect(spokenRange(text, 'はい。', 3)).toEqual({ start: 10, end: 13 });
    expect(spokenRange(text, 'はい。', 10)).toEqual({ start: 10, end: 13 });
  });

  it('finds nothing for words the answer does not hold, or none', () => {
    expect(spokenRange('はい。', '権限が必要です。')).toBeNull();
    expect(spokenRange('はい。', '。')).toBeNull();
  });

  it("looks in the newest answer first, and not in the owner's words", () => {
    const items = [jarvis('前の返事です。'), owner('予定は'), jarvis('午後は空いています。')];
    expect(spokenIn(items, '午後は空いています。', null)).toEqual({ id: 'a 午後は空いています。', start: 0, end: 10 });
    expect(spokenIn(items, '前の返事です。', null)?.id).toBe('a 前の返事です。');
    expect(spokenIn(items, '予定は', null)).toBeNull();
    expect(spokenIn(items, null, null)).toBeNull();
  });
});

describe('a long line read aloud, like captions', () => {
  it('keeps a line that fits where it is', () => {
    expect(captionShift(200, 150, 0.5)).toBe(0);
  });

  it('puts the words being read at the centre, its ends never in the fade', () => {
    expect(captionShift(200, 600, 0, 24)).toBe(24);
    expect(captionShift(200, 600, 0.1, 24)).toBe(24);
    expect(captionShift(200, 600, 0.5, 24)).toBe(-200);
    expect(captionShift(200, 600, 1, 24)).toBe(-424);
    expect(captionShift(200, 600, 0.95, 24)).toBe(-424);
  });

  it('slides from where a piece starts to where it ends', () => {
    const frames = captionFrames(200, 600, 0.5, 1, 4);
    expect(frames).toEqual([-200, -275, -350, -424, -424]);
  });
});

describe('an answer shown as far as it has been read aloud', () => {
  const answer = (id: string, turnId: string, text: string): Item => ({
    kind: 'assistant',
    id,
    turnId,
    parts: [{ type: 'text', text }],
    failed: false,
  });
  const items = [
    answer('a0', 'before', '前の返事です。'),
    owner('予定は'),
    answer('a1', 't', '三件あります。十時に会議です。'),
    answer('a2', 't', '昼は空いています。'),
  ];

  it('shows nothing of an answer before its first words are read', () => {
    const shown = readSoFar(items, ['t'], new Map(), null);
    expect(shown).toEqual(
      new Map([
        ['a1', 0],
        ['a2', 0],
      ]),
    );
    expect(shown.has('a0')).toBe(false);
  });

  it('shows what was read before the sentence read now, and nothing written after it', () => {
    const shown = readSoFar(items, ['t'], new Map([['a1', 7]]), { id: 'a1', start: 7, end: 15 });
    expect(shown.get('a1')).toBe(7);
    expect(shown.get('a2')).toBe(0);
  });

  it('keeps what was read between sentences, and shows an answer read past whole', () => {
    expect(readSoFar(items, ['t'], new Map([['a1', 15]]), null).get('a1')).toBe(15);
    const later = readSoFar(items, ['t'], new Map([['a1', 15]]), { id: 'a2', start: 0, end: 9 });
    expect(later.has('a1')).toBe(false);
    expect(later.get('a2')).toBe(0);
  });

  it('shows every answer whole once nothing is read', () => {
    expect(readSoFar(items, [], new Map([['a1', 7]]), null).size).toBe(0);
  });

  it('lets an ended turn go once the voice is quiet, and keeps one still being written', () => {
    const turns = new Map([
      ['ended', true],
      ['running', false],
    ]);
    expect(turnsReading(turns, true)).toEqual(['ended', 'running']);
    expect(turnsReading(turns, false)).toEqual(['running']);
    expect(turns.has('ended')).toBe(false);
  });

  it('unfolds the sentence being read as it is said', () => {
    const pace = { from: 0, to: 1, ms: 1_000, at: 0 };
    expect(unfolded('三件あります。', pace, 0)).toBe(0);
    expect(unfolded('三件あります。', pace, 500)).toBe(4);
    expect(unfolded('三件あります。', pace, 2_000)).toBe(7);
    expect(unfolded('三件あります。', null, 0)).toBe(7);
  });

  it('unfolds a piece from where the one before it ended', () => {
    expect(unfolded('あいうえおかきくけこ', { from: 0.5, to: 1, ms: 1_000, at: 0 }, 0)).toBe(5);
  });

  it('shows a word of a spaced language whole once it is begun', () => {
    const pace = { from: 0, to: 1, ms: 1_000, at: 0 };
    expect(unfolded('You have three meetings.', pace, 100)).toBe(3);
    expect(unfolded('You have three meetings.', pace, 300)).toBe(8);
  });
});
