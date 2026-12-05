import { describe, expect, it } from 'vitest';

import { Talk } from '../../app/voice-talk.ts';
import type { SendResult, StoredEvent } from '../../app/wrapper.ts';

function talking(answers: (SendResult | Error)[] = []) {
  const said: string[] = [];
  const sent: string[] = [];
  const done = { aborts: 0, hushes: 0 };
  const talk = new Talk({
    send: async (text) => {
      sent.push(text);
      const answer = answers.shift() ?? { turnId: 't1', seq: 1 };
      if (answer instanceof Error) throw answer;
      return answer;
    },
    abort: async () => {
      done.aborts += 1;
    },
    speak: (text) => said.push(text),
    hush: () => {
      done.hushes += 1;
    },
    lines: { unreachable: 'unreachable', answerFailed: 'failed', closedAlready: 'closed' },
  });
  let seq = 0;
  const event = (e: Record<string, unknown>) => {
    seq += 1;
    talk.event({ ...e, seq } as StoredEvent);
  };
  return { talk, said, sent, done, event };
}

describe('talking by voice', () => {
  it('sends a clear phrase as words, and reads the reply to the end when the conversation then clears', async () => {
    const { talk, said, sent, done, event } = talking();
    await talk.heard('会話をクリアして');
    expect(sent).toEqual(['会話をクリアして']);
    event({ type: 'text-delta', turnId: 't1', text: '新しく始めます。' });
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    event({ type: 'cleared' });
    expect(said).toEqual(['新しく始めます。']);
    expect(done.hushes).toBe(0);
  });

  it('sends the words and reads the answer a sentence at a time', async () => {
    const { talk, said, sent, event } = talking();
    talk.words = [{ word: '風土記', readings: ['ふどき'] }];
    await talk.heard('ふどきについて教えて');
    expect(sent).toEqual(['風土記について教えて']);
    event({ type: 'text-delta', turnId: 't1', text: '風土記は' });
    expect(said).toEqual([]);
    event({ type: 'text-delta', turnId: 't1', text: '古い記録です。続きは' });
    expect(said).toEqual(['ふどきは古い記録です。']);
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    expect(said).toEqual(['ふどきは古い記録です。', '続きは']);
  });

  it('reads only the turns it started', async () => {
    const { talk, said, event } = talking();
    event({ type: 'text-delta', turnId: 'typed', text: 'Typed answer.\n' });
    await talk.heard('hello');
    event({ type: 'notice', kind: 'x', message: 'A notice.' });
    expect(said).toEqual(['A notice.']);
  });

  it('does not read a missing permission, which the answer says in its own words', async () => {
    const { talk, said, event } = talking();
    await talk.heard('オンにしたよ');
    event({ type: 'notice', kind: 'permission', message: 'アクセシビリティの許可が要ります。' });
    event({ type: 'text-delta', turnId: 't1', text: 'まだ許可がないと返ってきます。' });
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    expect(said).toEqual(['まだ許可がないと返ってきます。']);
  });

  it('reads a missing permission after a failed turn, which no answer said', async () => {
    const { talk, said, event } = talking();
    await talk.heard('画面を読んで');
    event({ type: 'notice', kind: 'permission', message: 'アクセシビリティの許可が要ります。' });
    event({ type: 'turn-end', turnId: 't1', reason: 'failed' });
    expect(said.at(-1)).toBe('アクセシビリティの許可が要ります。');
    expect(said).toHaveLength(2);
  });

  it('reads a question asked in its turn, and keeps the turn when the words answer it', async () => {
    const { talk, said, done, event } = talking([
      { turnId: 't1', seq: 1 },
      { answered: 'a1', choice: 'allow' },
    ]);
    await talk.heard('delete the file');
    event({ type: 'text-delta', turnId: 't1', text: 'Checking' });
    event({ type: 'ask', turnId: 't1', askId: 'a1', spoken: 'May I delete it?' });
    expect(said).toEqual(['Checking', 'May I delete it?']);
    // Cutting in while it waits does not answer no.
    talk.cutIn();
    expect(done).toMatchObject({ aborts: 0, hushes: 1 });
    await talk.heard('allow');
    event({ type: 'ask-closed', askId: 'a1', choice: 'allow', by: 'message' });
    event({ type: 'text-delta', turnId: 't1', text: 'Deleted. ' });
    expect(said.at(-1)).toBe('Deleted.');
  });

  it('reads the rest of a typed turn whose question was answered by voice', async () => {
    const { talk, said, event } = talking([{ answered: 'a1', choice: '1' }]);
    event({ type: 'ask', turnId: 'typed', askId: 'a1', spoken: 'Which one?' });
    expect(said).toEqual([]);
    // The question's closing can arrive before the answer's reply.
    event({ type: 'ask-closed', askId: 'a1', choice: '1', by: 'message' });
    await talk.heard('the first');
    event({ type: 'text-delta', turnId: 'typed', text: 'Picked the first. ' });
    expect(said).toEqual(['Picked the first.']);
  });

  it('stops the voice and the answer when the owner cuts in', async () => {
    const { talk, said, done, event } = talking();
    await talk.heard('tell me a story');
    event({ type: 'text-delta', turnId: 't1', text: 'Once upon a time. ' });
    talk.cutIn();
    expect(done).toMatchObject({ aborts: 1, hushes: 1 });
    event({ type: 'text-delta', turnId: 't1', text: 'There was a king. ' });
    event({ type: 'turn-end', turnId: 't1', reason: 'aborted' });
    expect(said).toEqual(['Once upon a time.']);
    // Nothing left running: cutting in again only hushes.
    talk.cutIn();
    expect(done).toMatchObject({ aborts: 1, hushes: 2 });
  });

  it('says so when the answer fails or Jarvis cannot be reached', async () => {
    const { talk, said, event } = talking([{ turnId: 't1', seq: 1 }, new Error('down')]);
    await talk.heard('hi');
    event({ type: 'turn-end', turnId: 't1', reason: 'failed' });
    await talk.heard('hi again');
    expect(said).toEqual(['failed', 'unreachable']);
  });

  it('reads what came before the reply that names the turn', async () => {
    const { talk, said, event } = talking([{ turnId: 'fast', seq: 1 }]);
    event({ type: 'text-delta', turnId: 'fast', text: 'Too quick.' });
    event({ type: 'turn-end', turnId: 'fast', reason: 'failed' });
    expect(said).toEqual([]);
    await talk.heard('hello');
    expect(said).toEqual(['Too quick.', 'failed']);
    event({ type: 'notice', message: 'Later notice.' });
    expect(said).toEqual(['Too quick.', 'failed']);
  });

  it('reads what the wrapper says back instead of starting a turn', async () => {
    const { talk, said } = talking([
      { retry: 'a1', message: 'Sorry, should I go ahead?' },
      { closed: 'a1' },
      { duplicate: true },
    ]);
    await talk.heard('maybe');
    await talk.heard('allow');
    await talk.heard('allow');
    expect(said).toEqual(['Sorry, should I go ahead?', 'closed']);
  });

  it('asks a question again aloud only once, however much else it hears while it waits', async () => {
    const { talk, said, event } = talking([
      { retry: 'a1', message: 'Sorry, should I go ahead?' },
      { retry: 'a1', message: 'Sorry, should I go ahead?' },
      { retry: 'a1', message: 'Sorry, should I go ahead?' },
      { retry: 'a2', message: 'Sorry, should I go ahead?' },
    ]);
    event({
      type: 'ask',
      turnId: null,
      askId: 'a1',
      spoken: 'Run a command?',
      kind: 'permission',
      question: 'q',
      options: [],
    });
    await talk.heard('the radio');
    await talk.heard('Sorry, should I go ahead?');
    await talk.heard('someone talking');
    expect(said).toEqual(['Sorry, should I go ahead?']);
    event({ type: 'ask-closed', askId: 'a1', choice: null, by: 'timeout' });
    await talk.heard('again');
    expect(said).toEqual(['Sorry, should I go ahead?', 'Sorry, should I go ahead?']);
  });

  it('sends "stop" as words: what stops Jarvis is cutting in', async () => {
    const { talk, sent, done } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 2 },
    ]);
    await talk.heard('tell me');
    await talk.heard('ストップ');
    expect(done.aborts).toBe(0);
    expect(sent).toEqual(['tell me', 'ストップ']);
  });
});

describe('starting to speak sooner', () => {
  function timed() {
    const said: string[] = [];
    const starts: ((reading: number) => void)[] = [];
    const timings: unknown[] = [];
    let warmed = 0;
    let clock = 0;
    const talk = new Talk({
      send: async () => {
        clock += 50;
        return { turnId: 't1', seq: 1 };
      },
      abort: async () => undefined,
      speak: (text, started) => {
        said.push(text);
        if (started) starts.push(started);
      },
      hush: () => undefined,
      lines: { unreachable: 'unreachable', answerFailed: 'failed', closedAlready: 'closed' },
      warm: () => {
        warmed += 1;
      },
      timing: (timing) => timings.push(timing),
      now: () => clock,
    });
    let seq = 0;
    const event = (e: Record<string, unknown>) => {
      seq += 1;
      talk.event({ ...e, seq } as StoredEvent);
    };
    return {
      talk,
      said,
      starts,
      timings,
      event,
      warmed: () => warmed,
      tick: (ms: number) => {
        clock += ms;
      },
    };
  }

  it('reads what is written so far when the text stops for a step, without waiting for a full stop', async () => {
    const { talk, said, event } = timed();
    await talk.heard('天気を見て');
    event({ type: 'text-delta', turnId: 't1', text: 'Let me check the weather' });
    expect(said).toEqual([]);
    event({ type: 'text-end', turnId: 't1' });
    expect(said).toEqual(['Let me check the weather']);
    event({ type: 'text-delta', turnId: 't1', text: 'It is sunny.' });
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    expect(said).toEqual(['Let me check the weather', 'It is sunny.']);
  });

  it('does not read a typed turn when its text stops', () => {
    const { said, event } = timed();
    event({ type: 'text-delta', turnId: 'typed', text: 'Checking' });
    event({ type: 'text-end', turnId: 'typed' });
    expect(said).toEqual([]);
  });

  it('gets Jarvis ready when the owner starts talking, at most once every few seconds, and after a clear', () => {
    const { talk, event, warmed, tick } = timed();
    talk.warm();
    talk.warm();
    expect(warmed()).toBe(1);
    tick(6_000);
    talk.warm();
    expect(warmed()).toBe(2);
    event({ type: 'cleared' });
    expect(warmed()).toBe(3);
  });

  it('times a voice turn from its closing to the first sound, once', async () => {
    const { talk, starts, timings, event, tick } = timed();
    await talk.heard('こんにちは', 700);
    tick(1_000);
    event({ type: 'text-delta', turnId: 't1', text: 'こんにちは。' });
    tick(10);
    event({ type: 'text-delta', turnId: 't1', text: '元気です。' });
    expect(starts).toHaveLength(1);
    tick(300);
    starts[0]?.(250);
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    expect(timings).toEqual([
      { turnId: 't1', closed: 700, sent: 50, firstWords: 1_050, firstSentence: 1_050, firstSound: 1_360, reading: 250 },
    ]);
  });

  it('times a voice turn that never spoke as far as it went', async () => {
    const { talk, timings, event } = timed();
    await talk.heard('これをやって');
    event({ type: 'turn-end', turnId: 't1', reason: 'failed' });
    expect(timings).toEqual([{ turnId: 't1', sent: 50 }]);
  });
});
