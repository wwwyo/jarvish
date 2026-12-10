import { describe, expect, it } from 'vitest';

import type { Reply } from '../../app/conversation.ts';
import { nearFoot, opensFromReply, replySpaces } from '../../app/ReplyCard.tsx';

const visual = (space: string, title: string) => ({ type: 'visual' as const, visualId: title, title, html: '', space });

describe('the spaces a reply links to', () => {
  it('names each space once, by its newest title, in the order they first came', () => {
    const reply: Reply = {
      kind: 'assistant',
      id: 'a',
      turnId: 't',
      failed: false,
      parts: [
        { type: 'text', text: '出しました。' },
        visual('plan', '旅程'),
        visual('cost', '見積もり'),
        visual('plan', '旅程（改）'),
      ],
    };
    expect(replySpaces(reply)).toEqual([
      { space: 'plan', title: '旅程（改）' },
      { space: 'cost', title: '見積もり' },
    ]);
  });
});

describe('following a reply as it arrives', () => {
  it('keeps to the newest line until the owner scrolls up', () => {
    expect(nearFoot({ scrollHeight: 900, clientHeight: 320, scrollTop: 580 })).toBe(true);
    expect(nearFoot({ scrollHeight: 900, clientHeight: 320, scrollTop: 570 })).toBe(true);
    expect(nearFoot({ scrollHeight: 900, clientHeight: 320, scrollTop: 300 })).toBe(false);
  });
});

describe('a click on the reply', () => {
  const at = (inside: string | null) => ({
    closest: (selector: string) => (inside && selector.includes(inside) ? {} : null),
  });

  it('opens the notch from the reply text', () => {
    expect(opensFromReply(at(null), '')).toBe(true);
  });

  it('leaves links, buttons and selected text alone', () => {
    expect(opensFromReply(at('a'), '')).toBe(false);
    expect(opensFromReply(at('button'), '')).toBe(false);
    expect(opensFromReply(at(null), '一行目')).toBe(false);
  });
});
