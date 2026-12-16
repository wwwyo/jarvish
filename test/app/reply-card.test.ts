import { describe, expect, it } from 'vitest';

import { nearFoot, opensFromReply } from '../../app/ReplyCard.tsx';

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
