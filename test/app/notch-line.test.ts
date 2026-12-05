import { describe, expect, it } from 'vitest';

import type { Item } from '../../app/conversation.ts';
import { lastSentence, notchLine, type NotchLineInputs, oneLine } from '../../app/notch-line.ts';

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
    });
  });

  it('shows what Jarvis reads aloud, even after its turn has ended', () => {
    expect(notchLine({ ...base, saying: '午後は空いています。', items: [owner('予定は'), jarvis('全文')] })).toEqual({
      who: 'jarvis',
      text: '午後は空いています。',
    });
  });

  it("shows Jarvis's newest sentence as it comes in, and before its first words the owner's it answers", () => {
    expect(notchLine({ ...base, orb: 'answering', items: [owner('予定は'), jarvis('はい。午後は空いて')] })).toEqual({
      who: 'jarvis',
      text: '午後は空いて',
    });
    expect(notchLine({ ...base, orb: 'thinking', items: [jarvis('前の返事。'), owner('明日の天気は？')] })).toEqual({
      who: 'owner',
      text: '明日の天気は？',
    });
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
  });

  it('takes the last sentence, in Japanese or English', () => {
    expect(lastSentence('はい。午後は空いています。\n')).toBe('午後は空いています。');
    expect(lastSentence('Sure. The build passed!')).toBe('The build passed!');
    expect(lastSentence('Version 1.2 is out')).toBe('Version 1.2 is out');
    expect(lastSentence('')).toBe('');
  });
});
