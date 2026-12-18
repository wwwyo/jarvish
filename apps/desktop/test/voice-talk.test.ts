import type { EdgeCard, Looking, ScreenPoint } from '@navie/shared/edge-card.ts';
import { describe, expect, it } from 'vitest';

import { joined, Talk } from '../app/voice-talk.ts';
import type { SendResult, StoredEvent } from '../app/wrapper.ts';

function talking(answers: (SendResult | Error)[] = []) {
  const sent: string[] = [];
  const looked: Looking[] = [];
  const unsent: string[] = [];
  const sight: Looking = { card: null, pointer: null };
  const pointer: { screen: ScreenPoint | null } = { screen: null };
  const done = { aborts: 0 };
  let warmed = 0;
  const clock = { now: 1_000 };
  const voice = { listening: true };
  const talk = new Talk({
    now: () => clock.now,
    listening: () => voice.listening,
    look: async () => ({ ...sight }),
    point: async () => ({ pointer: pointer.screen }),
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
    warm: () => {
      warmed += 1;
    },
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
    voice,
    warmed: () => warmed,
  };
}

describe('talking by voice', () => {
  it('sends the words as the recognizer wrote them', async () => {
    const { talk, sent } = talking();
    await talk.heard('ふどきについて教えて');
    expect(sent).toEqual(['ふどきについて教えて']);
  });

  it('hands the words back to be sent again when Navie cannot be reached', async () => {
    const { talk, sent, unsent } = talking([new Error('down')]);
    await talk.heard('hi again');
    expect(sent).toEqual(['hi again']);
    expect(unsent).toEqual(['hi again']);
  });

  it('sends "stop" as words to the turn at work: Navie stops it itself', async () => {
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

  it('joins words said right after a turn silence ended, before Navie answered, and drops the turn sent', async () => {
    const { talk, sent, done, event, clock } = talking([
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
    event({ type: 'turn-end', turnId: 't1', reason: 'aborted' });
  });

  it('joins words said again after a turn Smart Turn was sure of on a new line, so Navie answers once', async () => {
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

  it('joins new words when Navie began answering while the owner talked, and drops that answer', async () => {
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

  it('joins however long the answer takes, and sends new words alone once Navie has shown words, acted or asked', async () => {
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
    expect(joined('Navie で', 'search して')).toBe('Navie でsearch して');
  });
});

describe('answering sooner', () => {
  it('gets Navie ready when the owner starts talking, at most once every few seconds, and after a clear', () => {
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
});

describe('the card the owner looks at', () => {
  const card: EdgeCard = { kind: 'past', id: 'p1' };
  const other: EdgeCard = { kind: 'past', id: 'p2' };
  const third: EdgeCard = { kind: 'past', id: 'p3' };

  it('goes with the words as it was when the owner began to talk, and stays with words joined to them', async () => {
    const { talk, sent, looked, sight, event, clock } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    sight.card = card;
    talk.talking();
    sight.card = other;
    talk.talking();
    await talk.heard('今日の予定は', { complete: false, looking: talk.took() });
    event({ type: 'turn-start', turnId: 't1', text: '今日の予定は' });
    clock.now += 1_500;
    talk.talking();
    sight.card = null;
    clock.now += 1_000;
    await talk.heard('何がある？', { looking: talk.took() });
    expect(sent).toEqual(['今日の予定は', '今日の予定は何がある？']);
    expect(looked).toEqual([
      { card, pointer: null },
      { card, pointer: null },
    ]);
  });

  it('keeps each talk to the card at its own start, even while the one before is still being typed elsewhere', async () => {
    const { talk, looked, sight } = talking();
    sight.card = card;
    talk.talking();
    const first = talk.took();
    sight.card = other;
    talk.talking();
    talk.settled();
    sight.card = third;
    await talk.heard('これを消して', { looking: talk.took() });
    expect(await first).toEqual({ card, pointer: null });
    expect(looked).toEqual([{ card: other, pointer: null }]);
  });

  it('looks again once a talk came to nothing, and when the words come with no start of talk seen', async () => {
    const { talk, looked, sight } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    sight.card = card;
    talk.talking();
    talk.took();
    sight.card = other;
    talk.talking();
    sight.card = third;
    await talk.heard('これを消して', { looking: talk.took() });
    await talk.heard('ありがとう');
    expect(looked).toEqual([
      { card: other, pointer: null },
      { card: third, pointer: null },
    ]);
  });

  it('takes where the pointer was when the user stopped speaking, also for words joined to the ones before', async () => {
    const { talk, looked, pointer, event, clock } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
      { turnId: 't3', seq: 5 },
    ]);
    const save = { x: 640, y: 310 };
    pointer.screen = save;
    talk.talking();
    pointer.screen = null;
    talk.stopped();
    pointer.screen = save;
    await talk.heard('これを', { complete: false, looking: talk.took(), pointing: talk.pointingAtStop() });
    event({ type: 'turn-start', turnId: 't1', text: 'これを' });
    clock.now += 1_500;
    talk.talking();
    talk.stopped();
    pointer.screen = null;
    await talk.heard('大きく', { looking: talk.took(), pointing: talk.pointingAtStop() });
    event({ type: 'turn-start', turnId: 't2', text: 'これを大きく' });
    clock.now += 60_000;
    pointer.screen = save;
    talk.talking();
    talk.stopped();
    talk.talking();
    pointer.screen = null;
    await talk.heard('次', { looking: talk.took(), pointing: talk.pointingAtStop() });
    expect(looked).toEqual([
      { card: null, pointer: null },
      { card: null, pointer: save },
      { card: null, pointer: null },
    ]);
  });

  it('takes where the pointer was in another app when they stopped speaking, and never where it was before', async () => {
    const { talk, looked, pointer } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    talk.talking();
    pointer.screen = { x: 320, y: 140 };
    talk.stopped();
    pointer.screen = null;
    await talk.heard('これ何？', { looking: talk.took(), pointing: talk.pointingAtStop() });
    talk.talking();
    talk.stopped();
    await talk.heard('ありがとう', { looking: talk.took(), pointing: talk.pointingAtStop() });
    expect(looked.map((each) => each.pointer)).toEqual([{ x: 320, y: 140 }, null]);
  });
});
