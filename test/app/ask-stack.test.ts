import { describe, expect, it } from 'vitest';

import { askStack, stillOpen } from '../../app/ask-stack.ts';
import type { OpenAsk } from '../../app/conversation.ts';

const ask = (askId: string): OpenAsk =>
  ({ askId, turnId: 't', kind: 'permission', question: askId, options: [] }) as unknown as OpenAsk;

describe('the stack of open questions', () => {
  it('shows every open question, the newest on top', () => {
    const asks = [ask('a1'), ask('a2'), ask('a3')];
    expect(askStack(asks, new Set(['a1', 'a2', 'a3'])).map((open) => open.askId)).toEqual(['a3', 'a2', 'a1']);
  });

  it('leaves out a question that has not settled yet', () => {
    const asks = [ask('a1'), ask('a2')];
    expect(askStack(asks, new Set(['a1'])).map((open) => open.askId)).toEqual(['a1']);
  });

  it('keeps the older ones when the top one is answered', () => {
    const shown = new Set(['a1', 'a2', 'a3']);
    const asks = [ask('a1'), ask('a3')];
    const kept = stillOpen(
      shown,
      asks.map((open) => open.askId),
    );
    expect([...kept]).toEqual(['a1', 'a3']);
    expect(askStack(asks, kept).map((open) => open.askId)).toEqual(['a3', 'a1']);
  });
});
