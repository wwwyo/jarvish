import { describe, expect, it } from 'vitest';

import { Talk } from '../../app/voice-talk.ts';
import type { SendResult, StoredEvent } from '../../app/wrapper.ts';

function talking(answers: (SendResult | Error)[] = []) {
  const said: string[] = [];
  const sent: string[] = [];
  const done = { aborts: 0, hushes: 0, clears: 0 };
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
    clear: async () => {
      done.clears += 1;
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
  it('starts the conversation over on the clear command, sending nothing and saying nothing', async () => {
    const { talk, said, sent, done, event } = talking();
    await talk.heard('ジャービス、会話をクリアして');
    expect(done.clears).toBe(1);
    expect(done.hushes).toBe(1);
    expect(sent).toEqual([]);
    expect(said).toEqual([]);
    // The rest of an answer under way is not read after it.
    await talk.heard('天気は');
    event({ type: 'text-delta', turnId: 't0', text: '晴れです。' });
    expect(said).toEqual([]);
    // In a longer sentence it is words like any other.
    await talk.heard('さっきの会話をクリアにまとめて表にしてから送って');
    expect(done.clears).toBe(1);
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

  it('stops what Jarvis says and does on "stop", and keeps sending what comes next', async () => {
    const { talk, sent, done } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 2 },
    ]);
    await talk.heard('tell me');
    await talk.heard('ストップ');
    expect(done.aborts).toBe(1);
    expect(done.hushes).toBeGreaterThan(0);
    await talk.heard('what time is it');
    expect(sent).toEqual(['tell me', 'what time is it']);
  });
});
