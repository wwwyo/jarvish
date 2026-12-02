import { describe, expect, it } from 'vitest';
import {
  type ConversationState,
  EMPTY,
  fold,
  lastExchange,
  modelPicked,
  orbState,
  shownParts,
} from '../../app/conversation.ts';
import { sameModel, tokens } from '../../app/StatusBar.tsx';
import type { StoredEvent } from '../../app/wrapper.ts';
import type { JarvisEvent } from '../../wrapper/events.ts';

function play(events: StoredEvent[]): ConversationState {
  return events.reduce(fold, EMPTY);
}

let seq = 0;
function at(event: JarvisEvent): StoredEvent {
  seq += 1;
  return { ...event, seq };
}

describe('what the panel shows', () => {
  it('shows a turn: the words, the streamed answer joined, a visual, then idle', () => {
    const state = play([
      at({ type: 'turn-start', turnId: 't1', text: '天気は？' }),
      at({ type: 'tool', turnId: 't1', phase: 'start', name: 'WebFetch' }),
      at({ type: 'text-delta', turnId: 't1', text: '晴れ' }),
      at({ type: 'text-delta', turnId: 't1', text: 'です。' }),
      at({ type: 'tool', turnId: 't1', phase: 'end', name: 'WebFetch' }),
      at({ type: 'visual', turnId: 't1', visualId: 'v-00000001', title: '気温', html: '<p>20℃</p>' }),
      at({ type: 'turn-end', turnId: 't1', reason: 'completed' }),
    ]);
    expect(state.items).toEqual([
      { kind: 'user', id: 'u-t1', text: '天気は？' },
      {
        kind: 'assistant',
        id: 'a-t1',
        turnId: 't1',
        failed: false,
        parts: [
          { type: 'text', text: '晴れです。' },
          { type: 'visual', visualId: 'v-00000001', title: '気温', html: '<p>20℃</p>' },
        ],
      },
    ]);
    expect(state.turnId).toBeNull();
    expect(state.tools).toEqual([]);
  });

  it('redraws a visual where it was first shown, and takes it away when closed', () => {
    const shown = play([
      at({ type: 'turn-start', turnId: 't2', text: '図で' }),
      at({ type: 'visual', turnId: 't2', visualId: 'v-00000002', title: '円', html: '<p>1</p>' }),
      at({ type: 'text-delta', turnId: 't2', text: 'どうぞ' }),
      at({ type: 'turn-end', turnId: 't2', reason: 'completed' }),
      at({ type: 'turn-start', turnId: 't3', text: '大きく' }),
      at({ type: 'visual', turnId: 't3', visualId: 'v-00000002', title: '円', html: '<p>2</p>' }),
    ]);
    const answer = shown.items.find((item) => item.kind === 'assistant' && item.turnId === 't2');
    expect(answer?.kind === 'assistant' && answer.parts).toEqual([
      { type: 'visual', visualId: 'v-00000002', title: '円', html: '<p>2</p>' },
      { type: 'text', text: 'どうぞ' },
    ]);
    expect(shown.items.some((item) => item.kind === 'assistant' && item.turnId === 't3')).toBe(false);
    const closed = [at({ type: 'visual-closed', visualId: 'v-00000002' })].reduce(fold, shown);
    const after = closed.items.find((item) => item.kind === 'assistant' && item.turnId === 't2');
    expect(after?.kind === 'assistant' && after.parts).toEqual([{ type: 'text', text: 'どうぞ' }]);
  });

  it('keeps each visual stored before visuals had ids', () => {
    const legacy = (html: string) =>
      at({ type: 'visual', turnId: 't9', title: '古い図', html } as unknown as JarvisEvent);
    const shown = play([
      at({ type: 'turn-start', turnId: 't9', text: '前の会話' }),
      legacy('<p>1</p>'),
      legacy('<p>2</p>'),
    ]);
    const answer = shown.items.find((item) => item.kind === 'assistant' && item.turnId === 't9');
    expect(answer?.kind === 'assistant' && answer.parts.map((part) => part.type === 'visual' && part.html)).toEqual([
      '<p>1</p>',
      '<p>2</p>',
    ]);
  });

  it('keeps open questions until they close, with the last words that did not answer', () => {
    const asked = play([
      at({
        type: 'ask',
        turnId: null,
        askId: 'q1',
        kind: 'permission',
        question: 'ファイルを消します。いいですか？',
        spoken: 'ファイルを消します。いいですか？「許可」か「やめて」で答えてください。',
        options: [
          { id: 'allow', label: '許可' },
          { id: 'deny', label: '許可しない' },
        ],
      }),
      at({ type: 'ask-retry', askId: 'q1', heard: 'うーん', message: 'もう一度' }),
    ]);
    expect(asked.asks).toHaveLength(1);
    expect(asked.asks[0]?.retry).toEqual({ heard: 'うーん', message: 'もう一度' });

    const closed = fold(asked, at({ type: 'ask-closed', askId: 'q1', choice: 'deny', by: 'person' }));
    expect(closed.asks).toEqual([]);
  });

  it('ignores an event it has already folded, so a replay after reconnecting changes nothing', () => {
    const first = at({ type: 'notice', kind: 'blocked', message: '止められました' });
    const state = play([first]);
    expect(fold(state, first)).toBe(state);
  });

  it('marks a failed turn', () => {
    const state = play([
      at({ type: 'turn-start', turnId: 't2', text: 'やって' }),
      at({ type: 'text-delta', turnId: 't2', text: '途中' }),
      at({ type: 'turn-end', turnId: 't2', reason: 'failed' }),
    ]);
    expect(state.items.at(-1)).toMatchObject({ kind: 'assistant', failed: true });
  });

  it('follows the steps of a turn, the last one finished, and when the turn started', () => {
    const started = play([
      at({ type: 'turn-start', turnId: 't1', text: '調べて' }),
      at({ type: 'tool', turnId: 't1', phase: 'start', name: 'REPL', label: 'コードで作業' }),
      at({ type: 'tool', turnId: 't1', phase: 'start', name: 'WebSearch', label: '「東京 天気」を検索' }),
    ]);
    expect(started.tools.map((step) => step.label)).toEqual(['コードで作業', '「東京 天気」を検索']);
    expect(started.steps).toBe(2);
    expect(started.turnStartedAt).not.toBeNull();

    const later = [
      at({ type: 'tool', turnId: 't1', phase: 'end', name: 'WebSearch', label: '「東京 天気」を検索' }),
      at({ type: 'tool', turnId: 't1', phase: 'end', name: 'REPL' }),
    ].reduce(fold, started);
    expect(later.tools).toEqual([]);
    expect(later.lastStep).toBe('コードで作業');

    const ended = fold(later, at({ type: 'turn-end', turnId: 't1', reason: 'completed' }));
    expect(ended).toMatchObject({ turnId: null, turnStartedAt: null, tools: [], lastStep: null, steps: 0 });
  });

  it('takes the turn’s start time from when the wrapper stored it', () => {
    const state = fold(EMPTY, { type: 'turn-start', turnId: 't1', text: 'x', seq: 1, at: '2026-12-02T00:00:00.000Z' });
    expect(state.turnStartedAt).toBe(Date.parse('2026-12-02T00:00:00.000Z'));
  });

  it('keeps the latest model and context, also across turns', () => {
    const state = play([
      at({ type: 'status', model: { id: 'claude-opus-5-5', name: 'Opus 5.5' }, context: null }),
      at({ type: 'status', model: null, context: { used: 84_000, size: 200_000, percent: 42 } }),
      at({ type: 'turn-start', turnId: 't9', text: 'x' }),
    ]);
    expect(state.model).toEqual({ id: 'claude-opus-5-5', name: 'Opus 5.5' });
    expect(state.context).toEqual({ used: 84_000, size: 200_000, percent: 42 });
  });

  it('counts a picked model, the default too, as switching until the next turn says which model answers', () => {
    const opus = { id: 'claude-opus-5-5', name: 'Opus 5.5' };
    let state = play([at({ type: 'status', model: opus, context: null })]);
    state = modelPicked(state);
    expect(state.modelSwitch).toBe('picked');
    // The end of the turn already under way is still the model from before.
    state = fold(state, at({ type: 'status', model: opus, context: null }));
    expect(state.modelSwitch).toBe('picked');
    state = fold(state, at({ type: 'turn-start', turnId: 't10', text: 'x' }));
    expect(state.modelSwitch).toBe('starting');
    state = fold(state, at({ type: 'status', model: { id: 'claude-fable-5-2', name: 'Fable 5.2' }, context: null }));
    expect(state.modelSwitch).toBeNull();
  });

  it('shapes the assistant after what Jarvis is doing', () => {
    expect(orbState(EMPTY, false)).toBe('offline');
    expect(orbState(EMPTY, true)).toBe('idle');
    let state = play([at({ type: 'turn-start', turnId: 'o1', text: '東京の天気' })]);
    expect(orbState(state, true)).toBe('thinking');
    state = fold(
      state,
      at({ type: 'tool', turnId: 'o1', phase: 'start', name: 'WebSearch', label: '「東京 天気」を検索' }),
    );
    expect(orbState(state, true)).toBe('working');
    state = fold(state, at({ type: 'tool', turnId: 'o1', phase: 'end', name: 'WebSearch' }));
    expect(orbState(state, true)).toBe('thinking');
    state = fold(state, at({ type: 'text-delta', turnId: 'o1', text: '晴れです' }));
    expect(orbState(state, true)).toBe('answering');
    state = fold(
      state,
      at({
        type: 'ask',
        askId: 'k1',
        turnId: 'o1',
        kind: 'permission',
        question: '開いてよいですか',
        options: [{ id: 'allow', label: '許可' }],
      } as JarvisEvent),
    );
    expect(orbState(state, true)).toBe('waiting');
  });

  it('keeps only the last exchange for the panel, and the UI pieces and visuals for their own window', () => {
    const state = play([
      at({ type: 'turn-start', turnId: 'x1', text: 'はじめ' }),
      at({ type: 'text-delta', turnId: 'x1', text: '前の答え' }),
      at({ type: 'visual', turnId: 'x1', visualId: 'v1', title: '図', html: '<p>1</p>' }),
      at({ type: 'turn-end', turnId: 'x1', reason: 'completed' }),
      at({ type: 'turn-start', turnId: 'x2', text: 'つぎ' }),
      at({ type: 'text-delta', turnId: 'x2', text: '今の答え' }),
      at({ type: 'ui', turnId: 'x2', blocks: [{ type: 'choices', options: ['はい'] }] }),
    ]);
    expect(lastExchange(state).map((item) => item.kind)).toEqual(['user', 'assistant']);
    expect(lastExchange(state)[0]).toMatchObject({ text: 'つぎ' });
    expect(shownParts(state).map(({ key, part }) => [key, part.type])).toEqual([
      ['v-v1', 'visual'],
      ['a-x2-1', 'ui'],
    ]);
  });

  it('takes the answering model for the picked one only when it is that model', () => {
    expect(sameModel('claude-opus-5-5', 'claude-opus-5-5')).toBe(true);
    expect(sameModel('claude-opus-5-5[1m]', 'claude-opus-5-5')).toBe(true);
    expect(sameModel('openai/gpt-4o-mini', 'openai/gpt-4o')).toBe(false);
  });

  it('writes token counts short', () => {
    expect(tokens(950)).toBe('950');
    expect(tokens(84_000)).toBe('84k');
    expect(tokens(12_345)).toBe('12.3k');
    expect(tokens(200_000)).toBe('200k');
    expect(tokens(1_000_000)).toBe('1M');
  });
});
