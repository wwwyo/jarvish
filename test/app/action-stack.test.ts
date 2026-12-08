import { describe, expect, it } from 'vitest';

import {
  actionStack,
  afterAnswered,
  besideCard,
  freshIds,
  pastAnswer,
  pastTime,
  pickCard,
  stillOpen,
} from '../../app/action-stack.ts';
import type { OpenAction } from '../../app/conversation.ts';
import { en } from '../../app/i18n/en.ts';
import type { PastAction } from '../../wrapper/events.ts';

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

describe('the actions answered before', () => {
  const past = (choice: string | null, by: PastAction['by'], kind: PastAction['kind'] = 'permission'): PastAction => ({
    actionId: 'a',
    kind,
    question: 'Run it?',
    options: [
      { id: 'allow', label: 'yes' },
      { id: 'deny', label: 'no' },
      { id: 'save', label: 'Save' },
    ],
    choice,
    by,
    at: '2026-12-06T10:00:00Z',
  });

  it('names a permission answer in the card’s own words', () => {
    expect(pastAnswer(past('allow', 'person'), en)).toBe(en.allowOption);
    expect(pastAnswer(past('always', 'person'), en)).toBe(en.alwaysOption);
    expect(pastAnswer(past('deny', 'words'), en)).toBe(en.denyOption);
  });

  it('names any other answer by its option', () => {
    expect(pastAnswer(past('save', 'person', 'question'), en)).toBe('Save');
    expect(pastAnswer(past('deny', 'person', 'question'), en)).toBe('no');
  });

  it('says when nobody answered', () => {
    expect(pastAnswer(past(null, 'timeout'), en)).toBe(en.actionTimedOut);
    expect(pastAnswer(past(null, 'abort'), en)).toBe(en.actionCancelled);
  });

  it('gives the clock for today, the day before that and the year of another year', () => {
    const at = new Date(2026, 11, 6, 9, 5).toISOString();
    expect(pastTime(at, new Date(2026, 11, 6, 20, 0))).toBe('9:05');
    expect(pastTime(at, new Date(2026, 11, 7, 8, 0))).toBe('12/6 9:05');
    expect(pastTime(at, new Date(2027, 0, 2, 8, 0))).toBe('2026/12/6 9:05');
    expect(pastTime('later', new Date())).toBe('');
  });
});

describe('the card beside the list', () => {
  const here = { action: ['a1', 'a2'], inbox: ['i-0000000a'], past: ['p1'] };

  it('shows the row picked while it is still listed, and only that kind of row', () => {
    expect(besideCard({ kind: 'inbox', id: 'i-0000000a' }, here)).toEqual({ kind: 'inbox', id: 'i-0000000a' });
    expect(besideCard({ kind: 'action', id: 'a3' }, here)).toBeNull();
    expect(besideCard({ kind: 'past', id: 'a1' }, here)).toBeNull();
    expect(besideCard(null, here)).toBeNull();
  });

  it('puts the row picked in place of the one shown, and takes it away when the same row is picked again', () => {
    const shown = { kind: 'action', id: 'a1' } as const;
    expect(pickCard(null, shown)).toEqual(shown);
    expect(pickCard(shown, { kind: 'action', id: 'a1' })).toBeNull();
    expect(pickCard(shown, { kind: 'past', id: 'a1' })).toEqual({ kind: 'past', id: 'a1' });
  });

  it('shows the newest question still waiting once the one shown is answered, and leaves other cards as they are', () => {
    expect(afterAnswered({ kind: 'action', id: 'a3' }, ['a2', 'a1'])).toEqual({ kind: 'action', id: 'a2' });
    expect(afterAnswered({ kind: 'action', id: 'a3' }, [])).toBeNull();
    expect(afterAnswered({ kind: 'action', id: 'a1' }, ['a2', 'a1'])).toEqual({ kind: 'action', id: 'a1' });
    expect(afterAnswered({ kind: 'inbox', id: 'i-0000000a' }, [])).toEqual({ kind: 'inbox', id: 'i-0000000a' });
    expect(afterAnswered(null, ['a2'])).toBeNull();
  });
});
