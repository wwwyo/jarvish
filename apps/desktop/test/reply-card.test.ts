import { describe, expect, it } from 'vitest';

import { nearFoot, opensFromReply, replyStayMs } from '../app/ReplyCard.tsx';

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

describe('how long a finished reply stays under the notch', () => {
  const text = (length: number) => ({ parts: [{ type: 'text' as const, text: 'あ'.repeat(length) }] });

  it('stays longer for a longer reply', () => {
    expect(replyStayMs(text(10))).toBeLessThan(replyStayMs(text(200)));
  });

  it('gives a one-word reply a few seconds and a long one no more than a minute', () => {
    expect(replyStayMs(text(2))).toBeGreaterThanOrEqual(5_000);
    expect(replyStayMs(text(5_000))).toBeLessThanOrEqual(60_000);
  });

  it('counts the words in a snippet and nothing for a frame', () => {
    const frame = { type: 'frame' as const, frameId: 'f1', title: '図' };
    expect(replyStayMs({ parts: [frame] })).toBe(replyStayMs(text(0)));
    expect(replyStayMs({ parts: [{ type: 'snippet', text: 'abc' }] })).toBe(replyStayMs(text(3)));
  });
});
