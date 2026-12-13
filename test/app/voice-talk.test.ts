import { describe, expect, it } from 'vitest';

import { joined, Talk } from '../../app/voice-talk.ts';
import type { SendResult, StoredEvent } from '../../app/wrapper.ts';
import type { EdgeCard, Looking } from '../../src/edge-card.ts';
import type { Pointed } from '../../src/pointed.ts';
import type { Seen } from '../../src/seen.ts';

function talking(answers: (SendResult | Error)[] = []) {
  const sent: string[] = [];
  const looked: Looking[] = [];
  const unsent: string[] = [];
  const sight: Looking = { space: null, card: null, pointed: null, seen: null };
  const pointer: { at: Pointed | null; seen: Seen | null } = { at: null, seen: null };
  const done = { aborts: 0 };
  const reactions: string[] = [];
  const timings: unknown[] = [];
  let warmed = 0;
  const clock = { now: 1_000 };
  const voice = { listening: true };
  const talk = new Talk({
    now: () => clock.now,
    listening: () => voice.listening,
    look: async () => ({ ...sight }),
    point: async () => ({ pointed: pointer.at, seen: pointer.seen }),
    send: async (text, looking) => {
      sent.push(text);
      looked.push(looking);
      clock.now += 50;
      const answer = answers.shift() ?? { turnId: 't1', seq: 1 };
      if (answer instanceof Error) throw answer;
      return answer;
    },
    abort: async () => {
      done.aborts += 1;
    },
    unsent: (text) => {
      unsent.push(text);
    },
    react: (emoji) => {
      reactions.push(emoji);
    },
    warm: () => {
      warmed += 1;
    },
    timing: (timing) => timings.push(timing),
  });
  let seq = 0;
  const event = (e: Record<string, unknown>) => {
    seq += 1;
    talk.event({ ...e, seq } as StoredEvent);
  };
  return {
    talk,
    sent,
    looked,
    unsent,
    sight,
    pointer,
    done,
    event,
    clock,
    reactions,
    timings,
    voice,
    warmed: () => warmed,
  };
}

describe('talking by voice', () => {
  it('sends the words, written the way the vocabulary spells them', async () => {
    const { talk, sent } = talking();
    talk.words = [{ word: '風土記', readings: ['ふどき'], mistakes: [] }];
    await talk.heard('ふどきについて教えて');
    expect(sent).toEqual(['風土記について教えて']);
  });

  it('hands the words back to be sent again when Jarvis cannot be reached', async () => {
    const { talk, sent, unsent } = talking([new Error('down')]);
    await talk.heard('hi again');
    expect(sent).toEqual(['hi again']);
    expect(unsent).toEqual(['hi again']);
  });

  it('nods for a turn Jarvis answered with a reaction', async () => {
    const { talk, reactions, event } = talking();
    await talk.heard('ok');
    event({ type: 'reaction', turnId: 't1', emoji: '👍' });
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    expect(reactions).toEqual(['👍']);
  });

  it('nods for a reaction that comes before the turn is named, and not for a turn it never saw start', async () => {
    const { talk, reactions, event } = talking();
    event({ type: 'reaction', turnId: 'typed', emoji: '🙏' });
    event({ type: 'reaction', turnId: 't1', emoji: '👍' });
    expect(reactions).toEqual([]);
    await talk.heard('ok');
    expect(reactions).toEqual(['👍']);
  });

  it('nods for a reaction to typed words, but not to a turn replayed from before the panel opened or while muted', () => {
    const { reactions, event, voice } = talking();
    event({ type: 'turn-start', turnId: 'old', text: 'ok', at: '2020-01-01T00:00:00.000Z' });
    event({ type: 'reaction', turnId: 'old', emoji: '🙏' });
    event({ type: 'turn-start', turnId: 'typed', text: 'ok', at: new Date().toISOString() });
    event({ type: 'reaction', turnId: 'typed', emoji: '👍' });
    voice.listening = false;
    event({ type: 'turn-start', turnId: 'muted', text: 'ok', at: new Date().toISOString() });
    event({ type: 'reaction', turnId: 'muted', emoji: '🎉' });
    expect(reactions).toEqual(['👍']);
  });

  it('nods in the turn whose question the words answered', async () => {
    const { talk, reactions, event } = talking([{ answered: 'a1', choice: '1' }]);
    event({ type: 'action', turnId: 'typed', actionId: 'a1' });
    event({ type: 'action-closed', actionId: 'a1', choice: '1', by: 'message' });
    await talk.heard('the first');
    event({ type: 'reaction', turnId: 'typed', emoji: '👍' });
    expect(reactions).toEqual(['👍']);
  });

  it('sends "stop" as words to the turn at work: Jarvis stops it itself', async () => {
    const { talk, sent, done } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't1', seq: 2, added: true },
    ]);
    await talk.heard('tell me');
    await talk.heard('ストップ');
    expect(done.aborts).toBe(0);
    expect(sent).toEqual(['tell me', 'ストップ']);
  });

  it('never joins words to words given to a turn at work, so that work is not stopped', async () => {
    const { talk, sent, done, clock } = talking([
      { turnId: 'typed', seq: 3, added: true },
      { turnId: 'typed', seq: 4, added: true },
    ]);
    await talk.heard('also check', { complete: false });
    clock.now += 500;
    talk.talking();
    await talk.heard('the README');
    expect(sent).toEqual(['also check', 'the README']);
    expect(done.aborts).toBe(0);
  });

  it('joins words said right after a turn silence ended, before Jarvis answered, and drops the turn sent', async () => {
    const { talk, sent, done, event, clock, reactions } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    await talk.heard('今日の予定は', { complete: false });
    event({ type: 'turn-start', turnId: 't1', text: '今日の予定は' });
    clock.now += 1_500;
    talk.talking();
    clock.now += 1_000;
    await talk.heard('何がある？');
    expect(sent).toEqual(['今日の予定は', '今日の予定は何がある？']);
    expect(done.aborts).toBe(1);
    event({ type: 'reaction', turnId: 't1', emoji: '🙏' });
    event({ type: 'turn-end', turnId: 't1', reason: 'aborted' });
    event({ type: 'reaction', turnId: 't2', emoji: '👍' });
    expect(reactions).toEqual(['👍']);
  });

  it('joins words said again after a turn Smart Turn was sure of on a new line, so Jarvis answers once', async () => {
    const { talk, sent, done, clock } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    await talk.heard('考える言葉でいいよ', { complete: true });
    clock.now += 800;
    talk.talking();
    clock.now += 1_200;
    await talk.heard('一時間', { complete: true });
    expect(sent).toEqual(['考える言葉でいいよ', '考える言葉でいいよ\n一時間']);
    expect(done.aborts).toBe(1);
  });

  it('joins new words when Jarvis began answering while the owner talked, and drops that answer', async () => {
    const { talk, sent, done, event, clock } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    await talk.heard('ペット開いて', { complete: false });
    clock.now += 800;
    talk.talking();
    event({ type: 'text-delta', turnId: 't1', text: '「ペット開いて」と届きました。' });
    clock.now += 1_200;
    await talk.heard('設定');
    expect(sent).toEqual(['ペット開いて', 'ペット開いて\n設定']);
    expect(done.aborts).toBe(1);
  });

  it('joins even when the owner goes on before the first words were taken', async () => {
    const { talk, sent, clock } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    const first = talk.heard("What's on");
    clock.now += 500;
    talk.talking();
    await Promise.all([first, talk.heard('today?')]);
    expect(sent).toEqual(["What's on", "What's on today?"]);
  });

  it('joins new words before the send was answered, while the answer came only during the talk', async () => {
    let taken: (result: SendResult) => void = () => {};
    const pending = new Promise<SendResult>((resolve) => {
      taken = resolve;
    });
    const { talk, sent, event, clock } = talking([pending as unknown as SendResult, { turnId: 't2', seq: 3 }]);
    const first = talk.heard('ペット開いて', { complete: false });
    event({ type: 'turn-start', turnId: 't1', text: 'ペット開いて' });
    clock.now += 800;
    talk.talking();
    event({ type: 'text-delta', turnId: 't1', text: 'ペットという' });
    clock.now += 1_200;
    const second = talk.heard('設定');
    taken({ turnId: 't1', seq: 1 });
    await Promise.all([first, second]);
    expect(sent).toEqual(['ペット開いて', 'ペット開いて\n設定']);
  });

  it('joins however long the answer takes, and sends new words alone once Jarvis has shown words, reacted, acted or asked', async () => {
    const shown = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    await shown.talk.heard('今日の予定は？');
    shown.clock.now += 500;
    shown.event({ type: 'text-delta', turnId: 't1', text: '会議が' });
    shown.clock.now += 500;
    shown.talk.talking();
    await shown.talk.heard('ありがとう');
    expect(shown.sent).toEqual(['今日の予定は？', 'ありがとう']);

    const settled = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    await settled.talk.heard('今日の予定は？');
    settled.talk.talking();
    settled.event({ type: 'text-delta', turnId: 't1', text: '会議が二つです。' });
    settled.talk.settled();
    settled.talk.talking();
    await settled.talk.heard('ありがとう');
    expect(settled.sent).toEqual(['今日の予定は？', 'ありがとう']);

    const late = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    await late.talk.heard('今日の予定は');
    late.clock.now += 60_000;
    late.talk.talking();
    await late.talk.heard('明日は？');
    expect(late.sent).toEqual(['今日の予定は', '今日の予定は明日は？']);

    const acted = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't1', seq: 4, added: true },
    ]);
    await acted.talk.heard('ペット開いて');
    acted.event({ type: 'turn-start', turnId: 't1', text: 'ペット開いて' });
    acted.event({ type: 'tool', turnId: 't1', phase: 'start', name: 'frame_add' });
    acted.talk.talking();
    await acted.talk.heard('大きく');
    expect(acted.sent).toEqual(['ペット開いて', '大きく']);
    expect(acted.done.aborts).toBe(0);

    const reacted = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    await reacted.talk.heard('ありがとう');
    reacted.event({ type: 'reaction', turnId: 't1', emoji: '👍' });
    reacted.talk.talking();
    await reacted.talk.heard('またね');
    expect(reacted.sent).toEqual(['ありがとう', 'またね']);

    const asked = talking([{ turnId: 't1', seq: 1 }, { answered: 'a1', choice: 'yes' } as SendResult]);
    await asked.talk.heard('消して');
    asked.event({ type: 'action', turnId: 't1', actionId: 'a1' });
    asked.clock.now += 500;
    asked.talk.talking();
    await asked.talk.heard('はい');
    expect(asked.sent).toEqual(['消して', 'はい']);
  });

  it('joins Japanese without a space and other languages with one', () => {
    expect(joined('今日の予定は', '何がある？')).toBe('今日の予定は何がある？');
    expect(joined("What's on ", 'today?')).toBe("What's on today?");
    expect(joined('Jarvis で', 'search して')).toBe('Jarvis でsearch して');
  });
});

describe('answering sooner', () => {
  it('gets Jarvis ready when the owner starts talking, at most once every few seconds, and after a clear', () => {
    const { talk, event, warmed, clock } = talking();
    talk.warm();
    talk.warm();
    expect(warmed()).toBe(1);
    clock.now += 6_000;
    talk.warm();
    expect(warmed()).toBe(2);
    event({ type: 'cleared' });
    expect(warmed()).toBe(3);
  });

  it('times a voice turn from its closing to its first words, once', async () => {
    const { talk, timings, event, clock } = talking();
    await talk.heard('こんにちは', { closedMs: 700, complete: true });
    clock.now += 1_000;
    event({ type: 'text-delta', turnId: 't1', text: 'こんにちは。' });
    clock.now += 10;
    event({ type: 'text-delta', turnId: 't1', text: '元気です。' });
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    expect(timings).toEqual([{ turnId: 't1', closed: 700, complete: true, sent: 50, firstWords: 1_050 }]);
  });

  it('times a voice turn that never wrote as far as it went', async () => {
    const { talk, timings, event } = talking();
    await talk.heard('これをやって');
    event({ type: 'turn-end', turnId: 't1', reason: 'failed' });
    expect(timings).toEqual([{ turnId: 't1', sent: 50 }]);
  });
});

describe('the space and the card the owner looks at', () => {
  const card: EdgeCard = { kind: 'inbox', id: 'i-0000000a' };

  it('goes with the words as it was when the owner began to talk, and stays with words joined to them', async () => {
    const { talk, sent, looked, sight, event, clock } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    sight.space = 'weather';
    sight.card = card;
    talk.talking();
    sight.space = 'budget';
    sight.card = null;
    talk.talking();
    await talk.heard('今日の予定は', { complete: false, looking: talk.took() });
    event({ type: 'turn-start', turnId: 't1', text: '今日の予定は' });
    clock.now += 1_500;
    talk.talking();
    sight.space = null;
    clock.now += 1_000;
    await talk.heard('何がある？', { looking: talk.took() });
    expect(sent).toEqual(['今日の予定は', '今日の予定は何がある？']);
    expect(looked).toEqual([
      { space: 'weather', card, pointed: null, seen: null },
      { space: 'weather', card, pointed: null, seen: null },
    ]);
  });

  it('keeps each talk to the space at its own start, even while the one before is still being typed elsewhere', async () => {
    const { talk, looked, sight } = talking();
    sight.space = 'weather';
    talk.talking();
    const first = talk.took();
    sight.space = 'budget';
    talk.talking();
    talk.settled();
    sight.space = 'todo';
    await talk.heard('これを消して', { looking: talk.took() });
    expect(await first).toEqual({ space: 'weather', card: null, pointed: null, seen: null });
    expect(looked).toEqual([{ space: 'budget', card: null, pointed: null, seen: null }]);
  });

  it('looks again once a talk came to nothing, and when the words come with no start of talk seen', async () => {
    const { talk, looked, sight } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    sight.space = 'weather';
    talk.talking();
    talk.took();
    sight.space = 'budget';
    talk.talking();
    sight.space = 'todo';
    sight.card = card;
    await talk.heard('これを消して', { looking: talk.took() });
    await talk.heard('ありがとう');
    expect(looked).toEqual([
      { space: 'budget', card: null, pointed: null, seen: null },
      { space: 'todo', card, pointed: null, seen: null },
    ]);
  });

  it('takes what the pointer was on when the user stopped speaking, also for words joined to the ones before', async () => {
    const { talk, looked, sight, pointer, event, clock } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
      { turnId: 't3', seq: 5 },
    ]);
    const save: Pointed = {
      space: 'budget',
      frame: 'f-0000000a',
      parts: [{ ref: 'c1', component: 'button', text: 'Save' }],
    };
    sight.space = 'weather';
    pointer.at = save;
    talk.talking();
    pointer.at = null;
    talk.stopped();
    pointer.at = save;
    await talk.heard('これを', { complete: false, looking: talk.took(), pointing: talk.pointingAtStop() });
    event({ type: 'turn-start', turnId: 't1', text: 'これを' });
    clock.now += 1_500;
    talk.talking();
    talk.stopped();
    pointer.at = null;
    await talk.heard('大きく', { looking: talk.took(), pointing: talk.pointingAtStop() });
    event({ type: 'turn-start', turnId: 't2', text: 'これを大きく' });
    clock.now += 60_000;
    pointer.at = save;
    talk.talking();
    talk.stopped();
    talk.talking();
    pointer.at = null;
    await talk.heard('次', { looking: talk.took(), pointing: talk.pointingAtStop() });
    expect(looked).toEqual([
      { space: 'weather', card: null, pointed: null, seen: null },
      { space: 'weather', card: null, pointed: save, seen: null },
      { space: 'weather', card: null, pointed: null, seen: null },
    ]);
  });

  it('takes the other app the user meant when they stopped speaking, and never the one from before', async () => {
    const { talk, looked, pointer } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    const safari: Seen = { pid: 42, app: 'Safari', window: 'Docs', pointer: { x: 300, y: 200 } };
    talk.talking();
    pointer.seen = safari;
    talk.stopped();
    pointer.seen = null;
    await talk.heard('これ何？', { looking: talk.took(), pointing: talk.pointingAtStop() });
    talk.talking();
    talk.stopped();
    await talk.heard('ありがとう', { looking: talk.took(), pointing: talk.pointingAtStop() });
    expect(looked.map((each) => each.seen)).toEqual([safari, null]);
  });
});
