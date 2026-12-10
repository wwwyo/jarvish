import { describe, expect, it } from 'vitest';

import type { Reply } from '../../app/conversation.ts';
import { replySpaces } from '../../app/ReplyCard.tsx';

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
