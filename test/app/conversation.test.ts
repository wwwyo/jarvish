import { describe, expect, it } from 'vitest';

import {
  type ConversationState,
  EMPTY,
  fold,
  lastExchange,
  latestReply,
  orbState,
  outsideNotices,
  recentExchanges,
} from '../../app/conversation.ts';
import { isLive, spaceOfLabel } from '../../app/space-window.ts';
import { tokens } from '../../app/StatusBar.tsx';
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

describe('images the owner sent', () => {
  it('shows their thumbnails with the words, after a reload too', () => {
    const state = play([
      at({ type: 'turn-start', turnId: 'i1', text: '', images: ['/9j/4AAQ'] }),
      at({ type: 'turn-add', turnId: 'i1', text: 'これも', images: ['/9j/4BBQ'] }),
    ]);
    expect(state.items).toMatchObject([
      { kind: 'user', text: '', images: ['/9j/4AAQ'] },
      { kind: 'user', text: 'これも', images: ['/9j/4BBQ'] },
    ]);
  });
});

describe('outside the notch', () => {
  it('offers the notices since the owner last spoke, and none after the next words', () => {
    const state = play([
      at({ type: 'turn-start', turnId: 'o1', text: 'ログを消して' }),
      at({ type: 'notice', kind: 'blocked', message: '止められました' }),
      at({ type: 'text-delta', turnId: 'o1', text: '消せませんでした。' }),
      at({ type: 'turn-end', turnId: 'o1', reason: 'completed' }),
    ]);
    expect(outsideNotices(state).map((notice) => [notice.notice, notice.message])).toEqual([
      ['blocked', '止められました'],
    ]);
    const next = fold(state, at({ type: 'turn-start', turnId: 'o2', text: 'ありがとう' }));
    expect(outsideNotices(next)).toEqual([]);
  });

  it('says a turn failed outside when no notice told why', () => {
    const state = play([
      at({ type: 'turn-start', turnId: 'o3', text: 'やって' }),
      at({ type: 'text-delta', turnId: 'o3', text: '途中' }),
      at({ type: 'turn-end', turnId: 'o3', reason: 'failed' }),
    ]);
    expect(outsideNotices(state)).toMatchObject([{ notice: 'failed', message: '' }]);
    const told = play([
      at({ type: 'turn-start', turnId: 'o4', text: 'やって' }),
      at({ type: 'notice', kind: 'failed', message: 'Claude Code が止まりました' }),
      at({ type: 'turn-end', turnId: 'o4', reason: 'failed' }),
    ]);
    expect(outsideNotices(told).map((notice) => notice.message)).toEqual(['Claude Code が止まりました']);
    const unrelated = play([
      at({ type: 'turn-start', turnId: 'o5', text: 'やって' }),
      at({ type: 'notice', kind: 'restarted', message: '起動し直しました' }),
      at({ type: 'text-delta', turnId: 'o5', text: '途中' }),
      at({ type: 'turn-end', turnId: 'o5', reason: 'failed' }),
    ]);
    expect(outsideNotices(unrelated).map((notice) => notice.notice)).toEqual(['restarted', 'failed']);
  });
});

describe('snippets', () => {
  it('keeps a snippet in the answer and offers the answer since the user last spoke', () => {
    const first = [
      at({ type: 'turn-start', turnId: 't1', text: 'コピーして' }),
      at({ type: 'text-delta', turnId: 't1', text: 'これです。' }),
      at({ type: 'snippet', turnId: 't1', text: 'pbcopy < a.txt' }),
      at({ type: 'text-delta', turnId: 't1', text: '貼ってください。' }),
      at({ type: 'turn-end', turnId: 't1', reason: 'completed' }),
    ];
    const state = play(first);
    expect(state.items.at(-1)).toMatchObject({
      kind: 'assistant',
      parts: [
        { type: 'text', text: 'これです。' },
        { type: 'snippet', text: 'pbcopy < a.txt' },
        { type: 'text', text: '貼ってください。' },
      ],
    });
    expect(latestReply(state)?.parts.map((part) => part.type)).toEqual(['text', 'snippet', 'text']);
    const next = play([...first, at({ type: 'turn-start', turnId: 't2', text: 'ありがとう' })]);
    expect(latestReply(next)).toBeNull();
  });

  it('offers a work report in place of the answer before it', () => {
    const state = play([
      at({ type: 'turn-start', turnId: 't1', text: 'コピーして' }),
      at({ type: 'snippet', turnId: 't1', text: 'pbcopy < a.txt' }),
      at({ type: 'turn-end', turnId: 't1', reason: 'completed' }),
      at({ type: 'turn-start', turnId: 't2', text: '', work: 'w1' }),
      at({ type: 'text-delta', turnId: 't2', text: '終わりました。' }),
      at({ type: 'turn-end', turnId: 't2', reason: 'completed' }),
    ]);
    expect(latestReply(state)?.parts).toEqual([{ type: 'text', text: '終わりました。' }]);
  });
});

describe('what the panel shows', () => {
  it('shows a turn: the words, the streamed answer joined, a frame, then idle', () => {
    const state = play([
      at({ type: 'turn-start', turnId: 't1', text: '天気は？' }),
      at({ type: 'tool', turnId: 't1', phase: 'start', name: 'WebFetch' }),
      at({ type: 'text-delta', turnId: 't1', text: '晴れ' }),
      at({ type: 'text-delta', turnId: 't1', text: 'です。' }),
      at({ type: 'tool', turnId: 't1', phase: 'end', name: 'WebFetch' }),
      at({ type: 'frame', turnId: 't1', frameId: 'f-00000001', title: '気温', space: 'weather' }),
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
          { type: 'frame', frameId: 'f-00000001', title: '気温', space: 'weather' },
        ],
      },
    ]);
    expect(state.turnId).toBeNull();
    expect(state.tools).toEqual([]);
  });

  it("shows words said while Jarvis worked as the owner's, with the rest of the answer under them", () => {
    const state = play([
      at({ type: 'turn-start', turnId: 'w1', text: 'ファイルを整理して' }),
      at({ type: 'text-delta', turnId: 'w1', text: '整理します。' }),
      at({ type: 'turn-add', turnId: 'w1', text: '画像は残して' }),
      at({ type: 'text-delta', turnId: 'w1', text: '画像は残しました。' }),
      at({ type: 'turn-end', turnId: 'w1', reason: 'completed' }),
    ]);
    expect(
      state.items.map((item) => [
        item.kind,
        item.kind === 'user' ? item.text : item.kind === 'assistant' ? item.parts : null,
      ]),
    ).toEqual([
      ['user', 'ファイルを整理して'],
      ['assistant', [{ type: 'text', text: '整理します。' }]],
      ['user', '画像は残して'],
      ['assistant', [{ type: 'text', text: '画像は残しました。' }]],
    ]);
    expect(state.turnId).toBeNull();
  });

  it("puts a reaction Jarvis answered with on the owner's words, with no answer under them", () => {
    const state = play([
      at({ type: 'turn-start', turnId: 'r1', text: 'ok' }),
      at({ type: 'reaction', turnId: 'r1', emoji: '👍' }),
      at({ type: 'turn-end', turnId: 'r1', reason: 'completed' }),
    ]);
    expect(state.items).toEqual([{ kind: 'user', id: 'u-r1', text: 'ok', reaction: '👍' }]);
    expect(lastExchange(state)).toEqual([{ kind: 'user', id: 'u-r1', text: 'ok', reaction: '👍' }]);
    expect(state.turnId).toBeNull();
  });

  it('puts the reaction on words that went on to the turn past a question, not on the words that started it', () => {
    const state = play([
      at({ type: 'turn-start', turnId: 'r2', text: 'ビルドして' }),
      at({ type: 'text-delta', turnId: 'r2', text: '始めます。' }),
      at({ type: 'action', turnId: 'r2', actionId: 'q9', kind: 'permission', question: 'q', options: [] }),
      at({ type: 'action-closed', actionId: 'q9', choice: null, by: 'words', heard: 'ありがとう' }),
      at({ type: 'reaction', turnId: 'r2', emoji: '🙏' }),
    ]);
    expect(state.items.flatMap((item) => (item.kind === 'user' ? [[item.text, item.reaction]] : []))).toEqual([
      ['ビルドして', undefined],
      ['ありがとう', '🙏'],
    ]);
  });

  it('redraws a frame where it was first shown, under its new title', () => {
    const shown = play([
      at({ type: 'turn-start', turnId: 't2', text: '図で' }),
      at({ type: 'frame', turnId: 't2', frameId: 'f-00000002', title: '円', space: 'shapes' }),
      at({ type: 'text-delta', turnId: 't2', text: 'どうぞ' }),
      at({ type: 'turn-end', turnId: 't2', reason: 'completed' }),
      at({ type: 'turn-start', turnId: 't3', text: '大きく' }),
      at({ type: 'frame', turnId: 't3', frameId: 'f-00000002', title: '大きな円', space: 'shapes' }),
    ]);
    const answer = shown.items.find((item) => item.kind === 'assistant' && item.turnId === 't2');
    expect(answer?.kind === 'assistant' && answer.parts).toEqual([
      { type: 'frame', frameId: 'f-00000002', title: '大きな円', space: 'shapes' },
      { type: 'text', text: 'どうぞ' },
    ]);
    expect(shown.items.some((item) => item.kind === 'assistant' && item.turnId === 't3')).toBe(false);
  });

  it('keeps open questions until they close, with the last words that did not answer', () => {
    const asked = play([
      at({
        type: 'action',
        turnId: null,
        actionId: 'q1',
        kind: 'permission',
        question: 'ファイルを消します。いいですか？',
        options: [
          { id: 'allow', label: '許可' },
          { id: 'deny', label: '許可しない' },
        ],
      }),
      at({ type: 'action-retry', actionId: 'q1', heard: 'うーん', message: 'もう一度' }),
    ]);
    expect(asked.actions).toHaveLength(1);
    expect(asked.actions[0]?.retry).toEqual({ heard: 'うーん', message: 'もう一度' });

    const closed = fold(asked, at({ type: 'action-closed', actionId: 'q1', choice: 'deny', by: 'person' }));
    expect(closed.actions).toEqual([]);
  });

  it('keeps the fields of a form card', () => {
    const fields = [{ id: 'TOKEN', label: 'TOKEN', type: 'secret' as const, required: true }];
    const asked = play([
      at({
        type: 'action',
        turnId: null,
        actionId: 'q3',
        kind: 'permission',
        question: 'q',

        options: [{ id: 'allow', label: '許可' }],
        fields,
      }),
    ]);
    expect(asked.actions[0]?.fields).toEqual(fields);
  });

  it("shows words that answered no question as the owner's, with the rest of the turn under them", () => {
    const state = play([
      at({ type: 'turn-start', turnId: 't1', text: 'ビルド消して' }),
      at({ type: 'text-delta', turnId: 't1', text: '消してもいいですか？' }),
      at({
        type: 'action',
        turnId: 't1',
        actionId: 'q2',
        kind: 'permission',
        question: 'q',

        options: [],
      }),
      at({ type: 'action-closed', actionId: 'q2', choice: null, by: 'words', heard: '今何時？' }),
      at({ type: 'text-delta', turnId: 't1', text: '3時です。' }),
      at({ type: 'turn-end', turnId: 't1', reason: 'completed' }),
    ]);
    expect(state.actions).toEqual([]);
    expect(
      state.items.map((item) => (item.kind === 'assistant' ? item.parts : item.kind === 'user' && item.text)),
    ).toEqual([
      'ビルド消して',
      [{ type: 'text', text: '消してもいいですか？' }],
      '今何時？',
      [{ type: 'text', text: '3時です。' }],
    ]);
    expect(lastExchange(state).map((item) => item.kind)).toEqual(['user', 'assistant']);
  });

  it('ignores an event it has already folded, so a replay after reconnecting changes nothing', () => {
    const first = at({ type: 'notice', kind: 'blocked', message: '止められました' });
    const state = play([first]);
    expect(fold(state, first)).toBe(state);
  });

  it('shows the same notice once in an exchange, and again after the next words', () => {
    const notice = { type: 'notice', kind: 'permission', message: 'アクセシビリティをオンに' } as const;
    const state = play([
      at({ type: 'turn-start', turnId: 't1', text: 'オンにしたよ' }),
      at(notice),
      at(notice),
      at({ type: 'text-delta', turnId: 't1', text: 'まだ許可がありません。' }),
      at({ type: 'turn-end', turnId: 't1', reason: 'completed' }),
    ]);
    expect(lastExchange(state).filter((item) => item.kind === 'notice')).toHaveLength(1);
    const next = [at({ type: 'turn-start', turnId: 't2', text: 'もう一回' }), at(notice)].reduce(fold, state);
    expect(lastExchange(next).filter((item) => item.kind === 'notice')).toHaveLength(1);
    const cleared = [at({ type: 'cleared' }), at(notice)].reduce(fold, state);
    expect(cleared.items.slice(cleared.start).filter((item) => item.kind === 'notice')).toHaveLength(1);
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
        type: 'action',
        actionId: 'k1',
        turnId: 'o1',
        kind: 'permission',
        question: '開いてよいですか',
        options: [{ id: 'allow', label: '許可' }],
      } as JarvisEvent),
    );
    expect(orbState(state, true)).toBe('waiting');
  });

  it('keeps a few exchanges before the last one above it, marking where the last one starts', () => {
    const turn = (id: string, text: string, answer: string) => [
      at({ type: 'turn-start', turnId: id, text }),
      at({ type: 'text-delta', turnId: id, text: answer }),
      at({ type: 'turn-end', turnId: id, reason: 'completed' }),
    ];
    const state = play([
      ...turn('r1', 'ひとつ', '1'),
      ...turn('r2', 'ふたつ', '2'),
      ...turn('r3', 'みっつ', '3'),
      ...turn('r4', 'よっつ', '4'),
    ]);
    const recent = recentExchanges(state, 2);
    expect(
      recent.items.filter((item) => item.kind === 'user').map((item) => item.kind === 'user' && item.text),
    ).toEqual(['ふたつ', 'みっつ', 'よっつ']);
    expect(recent.items[recent.from]).toMatchObject({ kind: 'user', text: 'よっつ' });
    expect(recent.items.slice(recent.from)).toEqual(lastExchange(state));
    expect(recentExchanges(play(turn('s1', 'だけ', 'x')), 2)).toMatchObject({ from: 0 });
    expect(recentExchanges(EMPTY)).toEqual({ items: [], from: 0 });
  });

  it('starts the panel over once the conversation is cleared', () => {
    const state = play([
      at({ type: 'turn-start', turnId: 'c1', text: '図で' }),
      at({ type: 'frame', turnId: 'c1', frameId: 'f-000000c1', title: '図', space: 'chart' }),
      at({ type: 'turn-end', turnId: 'c1', reason: 'completed' }),
      at({ type: 'cleared' }),
    ]);
    expect(lastExchange(state)).toEqual([]);
    expect(recentExchanges(state)).toEqual({ items: [], from: 0 });
  });

  it("takes only what happens while the page is open as live, and reads a space window's label", () => {
    const opened = Date.parse('2026-12-03T00:00:00Z');
    expect(isLive({ at: '2026-12-03T00:00:05Z' }, opened)).toBe(true);
    expect(isLive({ at: '2026-12-02T23:59:59Z' }, opened)).toBe(true);
    expect(isLive({ at: '2026-12-02T23:00:00Z' }, opened)).toBe(false);
    expect(isLive({}, opened)).toBe(false);
    expect(spaceOfLabel('space-weather')).toBe('weather');
    expect(spaceOfLabel('main')).toBeNull();
    expect(spaceOfLabel('spaces')).toBeNull();
    expect(spaceOfLabel('space-Weather')).toBeNull();
  });

  it('writes token counts short', () => {
    expect(tokens(950)).toBe('950');
    expect(tokens(84_000)).toBe('84k');
    expect(tokens(12_345)).toBe('12.3k');
    expect(tokens(200_000)).toBe('200k');
    expect(tokens(1_000_000)).toBe('1M');
  });

  it("keeps the work's progress from its events, and shows its report turn without the owner's words", () => {
    const state = play([
      at({ type: 'turn-start', turnId: 't1', text: 'ノートを取り込んで' }),
      at({ type: 'work-start', workId: 'aaaaaaaa', title: 'ノート', task: 'Bring in ~/notes.', kind: 'import' }),
      at({ type: 'turn-end', turnId: 't1', reason: 'completed' }),
      at({ type: 'work-step', workId: 'aaaaaaaa', label: 'notes/a.md' }),
      at({ type: 'work-step', workId: 'aaaaaaaa', label: 'notes/b.md' }),
    ]);
    expect(state.works.get('aaaaaaaa')).toMatchObject({ state: 'running', steps: 2, lastStep: 'notes/b.md' });

    const after = [
      at({ type: 'work-end', workId: 'aaaaaaaa', state: 'done', report: 'All pass.' }),
      at({ type: 'turn-start', turnId: 't2', text: '[Jarvis] The work…', work: 'aaaaaaaa' }),
      at({ type: 'work-told', workId: 'aaaaaaaa', ends: 1 }),
      at({ type: 'text-delta', turnId: 't2', text: '全部通りました。' }),
    ].reduce(fold, state);
    expect(after.works.get('aaaaaaaa')).toMatchObject({ state: 'done', report: 'All pass.', reported: true });
    expect(after.items.filter((item) => item.kind === 'user').map((item) => item.text)).toEqual(['ノートを取り込んで']);
    expect(after.items.at(-1)).toMatchObject({ kind: 'assistant', turnId: 't2' });
    expect(lastExchange(after)).toEqual([after.items.at(-1)]);
  });

  it('does not take a kept board turn for the owner’s words', () => {
    const stored = { type: 'turn-start', turnId: 't2', text: '[Jarvis] A board post…', board: 'b1' } as JarvisEvent;
    const state = play([at({ type: 'turn-start', turnId: 't1', text: 'テストを回して' }), at(stored)]);
    expect(state.items.filter((item) => item.kind === 'user').map((item) => item.text)).toEqual(['テストを回して']);
  });

  it('keeps the report of work that ended after a clear in sight', () => {
    const state = play([
      at({ type: 'turn-start', turnId: 't1', text: 'テストを回して' }),
      at({ type: 'turn-end', turnId: 't1', reason: 'completed' }),
      at({ type: 'cleared' }),
      at({ type: 'turn-start', turnId: 't2', text: '[Jarvis] The work…', work: 'aaaaaaaa' }),
      at({ type: 'text-delta', turnId: 't2', text: '全部通りました。' }),
    ]);
    expect(lastExchange(state)).toMatchObject([{ kind: 'assistant', turnId: 't2' }]);
  });

  it('keeps a card that stays until it is answered through a clear', () => {
    const card = { kind: 'permission' as const, question: 'Q', options: [{ id: 'allow', label: 'OK' }] };
    const state = play([
      at({ type: 'action', turnId: null, actionId: 'a1', stays: true, ...card }),
      at({ type: 'action', turnId: null, actionId: 'a2', ...card }),
      at({ type: 'cleared' }),
    ]);
    expect(state.actions.map((action) => action.actionId)).toEqual(['a1']);
  });

  it('counts a report told only for the ending it was about', () => {
    const state = play([
      at({ type: 'work-start', workId: 'aaaaaaaa', title: 'ノート', task: 'Bring in ~/notes.', kind: 'import' }),
      at({ type: 'work-end', workId: 'aaaaaaaa', state: 'done', report: 'One.' }),
      at({ type: 'work-end', workId: 'aaaaaaaa', state: 'done', report: 'Two.' }),
      at({ type: 'work-told', workId: 'aaaaaaaa', ends: 1 }),
    ]);
    expect(state.works.get('aaaaaaaa')).toMatchObject({ report: 'Two.', ends: 2, reported: false });
  });

  it('leaves out work sessions kept by an older Jarvis', () => {
    const old = { type: 'work-start', workId: 'bbbbbbbb', title: 'テスト', task: 'Run the tests.', resumeId: 'r1' };
    const state = play([at(old as JarvisEvent), at({ type: 'work-step', workId: 'bbbbbbbb', label: 'Running' })]);
    expect(state.works.size).toBe(0);
  });
});
