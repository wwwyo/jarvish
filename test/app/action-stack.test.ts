import { describe, expect, it } from 'vitest';

import { actionStack, freshIds, stillOpen } from '../../app/action-stack.ts';
import type { OpenAction } from '../../app/conversation.ts';

const action = (actionId: string): OpenAction =>
  ({ actionId, turnId: 't', kind: 'permission', question: actionId, options: [] }) as unknown as OpenAction;

describe('the stack of open actions', () => {
  it('shows every open question, the newest on top', () => {
    const actions = [action('a1'), action('a2'), action('a3')];
    expect(actionStack(actions, new Set(['a1', 'a2', 'a3'])).map((open) => open.actionId)).toEqual(['a3', 'a2', 'a1']);
  });

  it('leaves out a question that has not settled yet', () => {
    const actions = [action('a1'), action('a2')];
    expect(actionStack(actions, new Set(['a1'])).map((open) => open.actionId)).toEqual(['a1']);
  });

  it('keeps the older ones when the top one is answered', () => {
    const shown = new Set(['a1', 'a2', 'a3']);
    const actions = [action('a1'), action('a3')];
    const kept = stillOpen(
      shown,
      actions.map((open) => open.actionId),
    );
    expect([...kept]).toEqual(['a1', 'a3']);
    expect(actionStack(actions, kept).map((open) => open.actionId)).toEqual(['a3', 'a1']);
  });

  it('tells which actions have not been seen yet, so a new one unfolds the tab and chimes', () => {
    expect(freshIds(new Set(['a1']), ['a1', 'a2'])).toEqual(['a2']);
    expect(freshIds(new Set(['a1', 'a2']), ['a1'])).toEqual([]);
  });
});
