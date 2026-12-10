import { describe, expect, it } from 'vitest';

import type { Item } from '../../app/conversation.ts';
import { notchLine, type NotchLineInputs, oneLine } from '../../app/notch-line.ts';

const owner = (text: string): Item => ({ kind: 'user', id: `u ${text}`, text });
const jarvis = (text: string): Item => ({
  kind: 'assistant',
  id: `a ${text}`,
  turnId: 't',
  parts: [{ type: 'text', text }],
  failed: false,
});
const base: NotchLineInputs = { hearing: null, orb: 'idle', items: [] };

describe('the line of talk in the closed notch', () => {
  it("shows the owner's words while they talk, before anything else", () => {
    expect(notchLine({ ...base, hearing: '今日の予定は', orb: 'answering', items: [jarvis('はい。')] })).toEqual({
      text: '今日の予定は',
      active: true,
    });
  });

  it("keeps showing the owner's last words while Jarvis answers, since the answer has its own card", () => {
    expect(notchLine({ ...base, orb: 'answering', items: [owner('予定は'), jarvis('はい。午後は空いて')] })).toEqual({
      text: '予定は',
      active: false,
    });
    expect(notchLine({ ...base, orb: 'thinking', items: [jarvis('前の返事。'), owner('明日の天気は？')] })).toEqual({
      text: '明日の天気は？',
      active: false,
    });
    expect(notchLine({ ...base, orb: 'answering', items: [jarvis('自分から話しかけた。')] })).toBeNull();
  });

  it("shows the owner's words with the reaction Jarvis answered them with, also once its turn is over", () => {
    const reacted: Item = { kind: 'user', id: 'u ok', text: 'ok', reaction: '👍' };
    const line = { text: 'ok', active: false, reaction: '👍' };
    expect(notchLine({ ...base, orb: 'thinking', items: [jarvis('進めますか？'), reacted] })).toEqual(line);
    expect(notchLine({ ...base, reacted: true, items: [jarvis('進めますか？'), reacted] })).toEqual(line);
    expect(notchLine({ ...base, items: [jarvis('進めますか？'), reacted] })).toBeNull();
    expect(notchLine({ ...base, orb: 'offline', reacted: true, items: [reacted] })).toBeNull();
  });

  it('shows nothing while nothing is being said', () => {
    expect(notchLine({ ...base, items: [owner('予定は'), jarvis('空いています。')] })).toBeNull();
    expect(notchLine({ ...base, hearing: '  ' })).toBeNull();
    expect(notchLine({ ...base, orb: 'offline', items: [owner('予定は')] })).toBeNull();
  });
});

describe('text on one line', () => {
  it("drops Markdown's marks and line breaks", () => {
    expect(oneLine('**大事**な\n- `bun run test` を\n\n走らせる')).toBe('大事な bun run test を 走らせる');
    expect(oneLine('[ドキュメント](https://example.com/d)を見て')).toBe('ドキュメントを見て');
  });
});
