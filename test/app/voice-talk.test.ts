import { describe, expect, it } from 'vitest';

import { joined, Talk } from '../../app/voice-talk.ts';
import type { SendResult, StoredEvent } from '../../app/wrapper.ts';
import type { EdgeCard, Looking } from '../../src/edge-card.ts';

function talking(answers: (SendResult | Error)[] = []) {
  const said: string[] = [];
  const written: string[] = [];
  const sent: string[] = [];
  const looked: Looking[] = [];
  const sight: Looking = { space: null, card: null };
  const done = { aborts: 0, hushes: 0 };
  const reactions: string[] = [];
  const reading: string[] = [];
  const clock = { now: 1_000 };
  const voice = { speaks: true };
  const talk = new Talk({
    now: () => clock.now,
    speaks: () => voice.speaks,
    look: async () => ({ ...sight }),
    send: async (text, looking) => {
      sent.push(text);
      looked.push(looking);
      const answer = answers.shift() ?? { turnId: 't1', seq: 1 };
      if (answer instanceof Error) throw answer;
      return answer;
    },
    abort: async () => {
      done.aborts += 1;
    },
    speak: (text, _started, shown) => {
      said.push(text);
      written.push(shown ?? text);
    },
    hush: () => {
      done.hushes += 1;
    },
    react: (emoji) => {
      reactions.push(emoji);
    },
    reading: (turnId, now) => {
      reading.push(`${turnId} ${now}`);
    },
    lines: { unreachable: 'unreachable', answerFailed: 'failed', closedAlready: 'closed' },
  });
  let seq = 0;
  const event = (e: Record<string, unknown>) => {
    seq += 1;
    talk.event({ ...e, seq } as StoredEvent);
  };
  return { talk, said, written, sent, looked, sight, done, event, clock, reactions, reading, voice };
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
    talk.words = [{ word: '風土記', readings: ['ふどき'], mistakes: [] }];
    await talk.heard('ふどきについて教えて');
    expect(sent).toEqual(['風土記について教えて']);
    event({ type: 'text-delta', turnId: 't1', text: '風土記は' });
    expect(said).toEqual([]);
    event({ type: 'text-delta', turnId: 't1', text: '古い記録です。続きは' });
    expect(said).toEqual(['ふどきは古い記録です。']);
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    expect(said).toEqual(['ふどきは古い記録です。', '続きは']);
  });

  it('tells the notch each sentence as written, while the voice reads a word by its reading', async () => {
    const { talk, said, written, event } = talking();
    talk.words = [{ word: '風土記', readings: ['ふどき'], mistakes: [] }];
    await talk.heard('教えて');
    event({ type: 'text-delta', turnId: 't1', text: '**風土記**は古い記録です。' });
    expect(said).toEqual(['ふどきは古い記録です。']);
    expect(written).toEqual(['風土記は古い記録です。']);
  });

  it('says a path by the name of what it points to, in the voice and the notch alike', async () => {
    const { talk, said, written, event } = talking();
    await talk.heard('dotfiles を apply して');
    event({
      type: 'text-delta',
      turnId: 't1',
      text: 'apply できませんでした。Codex アプリが `.codex/config.toml` を書き換えています。',
    });
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    expect(said).toEqual(['apply できませんでした。', 'Codex アプリが config を書き換えています。']);
    expect(written).toEqual(said);
  });

  it('reads nothing for a turn Jarvis answered with a reaction, and has the notch nod instead', async () => {
    const { talk, said, reactions, event } = talking();
    await talk.heard('ok');
    event({ type: 'reaction', turnId: 't1', emoji: '👍' });
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    expect(said).toEqual([]);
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

  it('carries on reading an okay that lets the work go on, when Jarvis answers it in words', async () => {
    const { talk, said, reactions, event } = talking();
    await talk.heard('ok、進めて');
    event({ type: 'tool', turnId: 't1', phase: 'start', name: 'Bash' });
    event({ type: 'text-delta', turnId: 't1', text: '再起動しました。' });
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    expect(said).toEqual(['再起動しました。']);
    expect(reactions).toEqual([]);
  });

  it('reads nothing of a turn it never saw start', async () => {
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

  it('shows a step stopped by the safety check without reading it, even when the turn fails', async () => {
    const { talk, said, event } = talking();
    await talk.heard('ログを消して');
    event({
      type: 'notice',
      kind: 'blocked',
      message: '「コマンドを実行します」は自動モードの安全確認で止められました。',
    });
    event({ type: 'text-delta', turnId: 't1', text: '消せませんでした。' });
    event({ type: 'turn-end', turnId: 't1', reason: 'failed' });
    expect(said).not.toContain('「コマンドを実行します」は自動モードの安全確認で止められました。');
    expect(said[0]).toBe('消せませんでした。');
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
    event({ type: 'action', turnId: 't1', actionId: 'a1', spoken: 'May I delete it?' });
    expect(said).toEqual(['Checking', 'May I delete it?']);
    talk.cutIn();
    expect(done).toMatchObject({ aborts: 0, hushes: 1 });
    await talk.heard('allow');
    event({ type: 'action-closed', actionId: 'a1', choice: 'allow', by: 'message' });
    event({ type: 'text-delta', turnId: 't1', text: 'Deleted. ' });
    expect(said.at(-1)).toBe('Deleted.');
  });

  it('reads the rest of a turn it was not reading once its question is answered by voice', async () => {
    const { talk, said, event } = talking([{ answered: 'a1', choice: '1' }]);
    event({ type: 'action', turnId: 'typed', actionId: 'a1', spoken: 'Which one?' });
    expect(said).toEqual([]);
    event({ type: 'action-closed', actionId: 'a1', choice: '1', by: 'message' });
    await talk.heard('the first');
    event({ type: 'text-delta', turnId: 'typed', text: 'Picked the first. ' });
    expect(said).toEqual(['Picked the first.']);
  });

  it('tells the card which answers it reads aloud, until their last words are on their way', async () => {
    const { talk, said, event, reading } = talking();
    await talk.heard('今日の予定は');
    expect(reading).toEqual(['t1 on']);
    event({ type: 'text-delta', turnId: 't1', text: '三件あります' });
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    expect(said).toEqual(['三件あります']);
    expect(reading).toEqual(['t1 on', 't1 ended']);
    event({ type: 'text-delta', turnId: 'typed', text: 'Done. ' });
    event({ type: 'turn-end', turnId: 'typed', reason: 'completed' });
    expect(reading).toEqual(['t1 on', 't1 ended']);
  });

  it('tells the card an answer cut off or joined into later words is not read', async () => {
    const cut = talking();
    await cut.talk.heard('tell me a story');
    cut.talk.cutIn();
    cut.event({ type: 'turn-end', turnId: 't1', reason: 'aborted' });
    expect(cut.reading).toEqual(['t1 on', 't1 off', 't1 off']);

    const joinedTurn = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 2 },
    ]);
    await joinedTurn.talk.heard('明日の');
    joinedTurn.talk.talking();
    await joinedTurn.talk.heard('天気は');
    expect(joinedTurn.reading).toEqual(['t1 on', 't1 off', 't2 on']);
  });

  it('stops only the voice when the owner cuts in, and reads what the work says after their words', async () => {
    const { talk, said, sent, done, event } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't1', seq: 4, added: true },
    ]);
    await talk.heard('tell me a story');
    event({ type: 'turn-start', turnId: 't1', text: 'tell me a story' });
    event({ type: 'text-delta', turnId: 't1', text: 'Once upon a time. ' });
    talk.cutIn();
    expect(done).toMatchObject({ aborts: 0, hushes: 1 });
    event({ type: 'text-delta', turnId: 't1', text: 'There was a king. ' });
    await talk.heard('make it short');
    expect(sent).toEqual(['tell me a story', 'make it short']);
    event({ type: 'turn-add', turnId: 't1', text: 'make it short' });
    event({ type: 'text-delta', turnId: 't1', text: 'The king lived happily. ' });
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    expect(said).toEqual(['Once upon a time.', 'The king lived happily.']);
    expect(done.aborts).toBe(0);
  });

  it('reads the words before a snippet at once and never the snippet', async () => {
    const { talk, said, event } = talking([{ turnId: 't1', seq: 1 }]);
    await talk.heard('copy the token');
    event({ type: 'turn-start', turnId: 't1', text: 'copy the token' });
    event({ type: 'text-delta', turnId: 't1', text: 'Run this:' });
    expect(said).toEqual([]);
    event({ type: 'snippet', turnId: 't1', text: 'mise exec -- printenv TOKEN | pbcopy' });
    expect(said).toEqual(['Run this:']);
    event({ type: 'text-delta', turnId: 't1', text: 'Then paste it. ' });
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    expect(said).toEqual(['Run this:', 'Then paste it.']);
  });

  it('after a cut-in that gave no words, reads again what the work says after its next step', async () => {
    const { talk, said, done, event } = talking([{ turnId: 't1', seq: 1 }]);
    await talk.heard('tidy the folder');
    event({ type: 'turn-start', turnId: 't1', text: 'tidy the folder' });
    event({ type: 'text-delta', turnId: 't1', text: 'Looking at it. ' });
    talk.cutIn();
    event({ type: 'text-delta', turnId: 't1', text: 'There are many files. ' });
    event({ type: 'text-end', turnId: 't1' });
    event({ type: 'tool', turnId: 't1', phase: 'start', name: 'Bash' });
    event({ type: 'text-delta', turnId: 't1', text: 'Done, three moved. ' });
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    expect(said).toEqual(['Looking at it.', 'Done, three moved.']);
    expect(done.aborts).toBe(0);
  });

  it('reads the answer to words given to a turn from before the panel opened, from those words on', async () => {
    const { talk, said, event } = talking([{ turnId: 'typed', seq: 3, added: true }]);
    event({ type: 'turn-start', turnId: 'typed', text: 'fix the tests' });
    event({ type: 'text-delta', turnId: 'typed', text: 'Running them now. ' });
    event({ type: 'turn-add', turnId: 'typed', text: 'how is it going?' });
    event({ type: 'text-delta', turnId: 'typed', text: 'Two are left. ' });
    expect(said).toEqual([]);
    await talk.heard('how is it going?');
    event({ type: 'text-delta', turnId: 'typed', text: 'Fixing them. ' });
    expect(said).toEqual(['Two are left.', 'Fixing them.']);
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
    const { talk, said } = talking([{ closed: 'a1' }, { duplicate: true }]);
    await talk.heard('allow');
    await talk.heard('allow');
    expect(said).toEqual(['closed']);
  });

  it('reads on in the turn that asked when words talked past its open question, and says nothing of the question', async () => {
    const { talk, said, event } = talking([{ turnId: 'typed', seq: 5, added: true }]);
    event({ type: 'action', turnId: 'typed', actionId: 'a1', spoken: 'Run a command?' });
    expect(said).toEqual([]);
    await talk.heard('what time is it?');
    event({ type: 'text-delta', turnId: 'typed', text: 'It is three. ' });
    expect(said).toEqual(['It is three.']);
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

  it('joins words said right after a turn silence ended, before Jarvis answered, and drops the turn sent', async () => {
    const { talk, said, sent, done, event, clock } = talking([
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
    expect(done).toMatchObject({ hushes: 1, aborts: 1 });
    event({ type: 'text-delta', turnId: 't1', text: 'どの日の' });
    event({ type: 'turn-end', turnId: 't1', reason: 'aborted' });
    event({ type: 'text-delta', turnId: 't2', text: '会議が二つあります。' });
    expect(said).toEqual(['会議が二つあります。']);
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
    const { talk, said, sent, done, event, clock, reading } = talking([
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
    expect(said).toEqual([]);
    expect(reading).toContain('t1 off');
    event({ type: 'text-delta', turnId: 't2', text: '設定を開きます。' });
    expect(said).toEqual(['設定を開きます。']);
  });

  it('joins new words while the answer is still unread', async () => {
    const { talk, sent, event, clock } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    await talk.heard('ペット開いて', { complete: false });
    event({ type: 'text-delta', turnId: 't1', text: 'ペットという' });
    clock.now += 800;
    talk.talking();
    clock.now += 1_200;
    await talk.heard('設定');
    expect(sent).toEqual(['ペット開いて', 'ペット開いて\n設定']);
  });

  it('joins new words while the answer is unread, even before the send was answered', async () => {
    let taken: (result: SendResult) => void = () => {};
    const pending = new Promise<SendResult>((resolve) => {
      taken = resolve;
    });
    const { talk, sent, event, clock } = talking([pending as unknown as SendResult, { turnId: 't2', seq: 3 }]);
    const first = talk.heard('ペット開いて', { complete: false });
    event({ type: 'turn-start', turnId: 't1', text: 'ペット開いて' });
    event({ type: 'text-delta', turnId: 't1', text: 'ペットという' });
    clock.now += 800;
    talk.talking();
    clock.now += 1_200;
    const second = talk.heard('設定');
    taken({ turnId: 't1', seq: 1 });
    await Promise.all([first, second]);
    expect(sent).toEqual(['ペット開いて', 'ペット開いて\n設定']);
  });

  it('sends the next words on their own after an answer of only an emoji, which the voice skips', async () => {
    const { talk, said, sent, event } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    await talk.heard('これ見て');
    event({ type: 'turn-start', turnId: 't1', text: 'これ見て' });
    event({ type: 'text-delta', turnId: 't1', text: '👍' });
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    talk.talking();
    await talk.heard('じゃあ次は');
    expect(said).toEqual([]);
    expect(sent).toEqual(['これ見て', 'じゃあ次は']);
  });

  it('joins even when the owner goes on before the first words were taken', async () => {
    const { talk, said, sent, event, clock } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    const first = talk.heard("What's on");
    clock.now += 500;
    talk.talking();
    await Promise.all([first, talk.heard('today?')]);
    expect(sent).toEqual(["What's on", "What's on today?"]);
    event({ type: 'text-delta', turnId: 't1', text: 'Which day? ' });
    event({ type: 'turn-end', turnId: 't1', reason: 'aborted' });
    event({ type: 'text-delta', turnId: 't2', text: 'Two meetings. ' });
    expect(said).toEqual(['Two meetings.']);
  });

  it('joins however long the answer takes, and sends new words alone once Jarvis has spoken, reacted, acted or asked', async () => {
    const spoke = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    await spoke.talk.heard('今日の予定は？');
    spoke.clock.now += 500;
    spoke.event({ type: 'text-delta', turnId: 't1', text: '会議が二つです。' });
    spoke.clock.now += 500;
    spoke.talk.talking();
    await spoke.talk.heard('ありがとう');
    expect(spoke.sent).toEqual(['今日の予定は？', 'ありがとう']);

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
    acted.event({ type: 'tool', turnId: 't1', phase: 'start', name: 'show_visual' });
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
    asked.event({ type: 'action', turnId: 't1', actionId: 'a1', spoken: '' });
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

  it('does not read a turn it never saw start when its text stops', () => {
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
    await talk.heard('こんにちは', { closedMs: 700, complete: true });
    tick(1_000);
    event({ type: 'text-delta', turnId: 't1', text: 'こんにちは。' });
    tick(10);
    event({ type: 'text-delta', turnId: 't1', text: '元気です。' });
    expect(starts).toHaveLength(1);
    tick(300);
    starts[0]?.(250);
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    expect(timings).toEqual([
      {
        turnId: 't1',
        closed: 700,
        complete: true,
        sent: 50,
        firstWords: 1_050,
        firstSentence: 1_050,
        firstSound: 1_360,
        reading: 250,
      },
    ]);
  });

  it('times a voice turn that never spoke as far as it went', async () => {
    const { talk, timings, event } = timed();
    await talk.heard('これをやって');
    event({ type: 'turn-end', turnId: 't1', reason: 'failed' });
    expect(timings).toEqual([{ turnId: 't1', sent: 50 }]);
  });

  it('reads aloud the report of work that just ended, but not one replayed from before the panel opened', () => {
    const { said, reading, event } = talking();
    event({ type: 'turn-start', turnId: 'old', text: 'report', work: 'aaaaaaaa', at: '2020-01-01T00:00:00.000Z' });
    event({ type: 'text-delta', turnId: 'old', text: '前の作業です。' });
    event({ type: 'turn-end', turnId: 'old', reason: 'completed' });
    event({ type: 'turn-start', turnId: 'w1', text: 'report', work: 'bbbbbbbb', at: new Date().toISOString() });
    event({ type: 'text-delta', turnId: 'w1', text: 'テストは全部通りました。' });
    event({ type: 'turn-end', turnId: 'w1', reason: 'completed' });
    expect(said).toEqual(['テストは全部通りました。']);
    expect(reading).toEqual(['w1 on', 'w1 ended']);
  });

  it('reads nothing of a board report answered with a bare emoji, and the words around an emoji without it', () => {
    const { said, written, reading, event } = talking();
    const at = new Date().toISOString();
    event({ type: 'turn-start', turnId: 'b1', text: 'On the Vercel board: done.', board: 'msg_1', at });
    event({ type: 'text-delta', turnId: 'b1', text: '👍' });
    event({ type: 'text-end', turnId: 'b1' });
    event({ type: 'turn-end', turnId: 'b1', reason: 'completed' });
    event({ type: 'turn-start', turnId: 'b2', text: 'On the Vercel board: merged.', board: 'msg_2', at });
    event({ type: 'text-delta', turnId: 'b2', text: '取り込みました 🎉。' });
    event({ type: 'turn-end', turnId: 'b2', reason: 'completed' });
    expect(said).toEqual(['取り込みました 。']);
    expect(written).toEqual(['取り込みました 🎉。']);
    expect(reading).toEqual(['b1 on', 'b1 ended', 'b2 on', 'b2 ended']);
  });

  it('reads aloud the answer to typed words and the report added to it, as for spoken words', () => {
    const { said, reading, event } = talking();
    event({ type: 'turn-start', turnId: 'typed', text: 'メモして', at: new Date().toISOString() });
    event({ type: 'text-delta', turnId: 'typed', text: '書きました。' });
    event({ type: 'turn-add', turnId: 'typed', text: 'report', work: 'aaaaaaaa', at: new Date().toISOString() });
    event({ type: 'text-delta', turnId: 'typed', text: '作業も終わりました。' });
    event({ type: 'turn-end', turnId: 'typed', reason: 'completed' });
    expect(said).toEqual(['書きました。', '作業も終わりました。']);
    expect(reading).toEqual(['typed on', 'typed ended']);
  });

  it('reads aloud the answer to words typed into a typed turn at work', () => {
    const { said, event } = talking();
    const at = new Date().toISOString();
    event({ type: 'turn-start', turnId: 'typed', text: 'fix the tests', at });
    event({ type: 'text-delta', turnId: 'typed', text: 'Running them now. ' });
    event({ type: 'turn-add', turnId: 'typed', text: 'how is it going?', at });
    event({ type: 'text-delta', turnId: 'typed', text: 'Two are left. ' });
    event({ type: 'turn-end', turnId: 'typed', reason: 'completed' });
    expect(said).toEqual(['Running them now.', 'Two are left.']);
  });

  it('reads a spoken turn once, whether its start comes before or after the words are taken', async () => {
    const { talk, said, event } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    const first = talk.heard('hello');
    event({ type: 'turn-start', turnId: 't1', text: 'hello', at: new Date().toISOString() });
    await first;
    event({ type: 'text-delta', turnId: 't1', text: 'Hi. ' });
    event({ type: 'turn-end', turnId: 't1', reason: 'completed' });
    await talk.heard('thanks');
    event({ type: 'turn-start', turnId: 't2', text: 'thanks', at: new Date().toISOString() });
    event({ type: 'text-delta', turnId: 't2', text: 'Any time. ' });
    event({ type: 'turn-end', turnId: 't2', reason: 'completed' });
    expect(said).toEqual(['Hi.', 'Any time.']);
  });

  it('reads typed words the same as spoken words that were set aside', async () => {
    const { talk, said, event } = talking([{ ignored: true }]);
    await talk.heard('ok');
    event({ type: 'turn-start', turnId: 'typed', text: 'ok', at: new Date().toISOString() });
    event({ type: 'text-delta', turnId: 'typed', text: 'Noted. ' });
    event({ type: 'turn-end', turnId: 'typed', reason: 'completed' });
    expect(said).toEqual(['Noted.']);
  });

  it('keeps a dropped spoken turn silent however many words are sent before its start comes', async () => {
    const { talk, said, event, clock } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
      ...Array.from({ length: 10 }, (_, n) => ({ turnId: `n${n}`, seq: 10 + n })),
    ]);
    const first = talk.heard("What's on");
    clock.now += 500;
    talk.talking();
    await Promise.all([first, talk.heard('today?')]);
    for (let n = 0; n < 10; n += 1) await talk.heard(`more ${n}`, { complete: true });
    event({ type: 'turn-start', turnId: 't1', text: "What's on", at: new Date().toISOString() });
    event({ type: 'text-delta', turnId: 't1', text: 'Which day? ' });
    event({ type: 'turn-end', turnId: 't1', reason: 'aborted' });
    expect(said).toEqual([]);
  });

  it('keeps a dropped spoken turn silent when its send fails after the words went', async () => {
    const { talk, said, event, clock } = talking([new Error('no answer'), { turnId: 't2', seq: 3 }]);
    const first = talk.heard("What's on");
    clock.now += 500;
    talk.talking();
    await Promise.all([first, talk.heard('today?')]);
    event({ type: 'turn-start', turnId: 't1', text: "What's on", at: new Date().toISOString() });
    event({ type: 'text-delta', turnId: 't1', text: 'Which day? ' });
    event({ type: 'turn-end', turnId: 't1', reason: 'aborted' });
    expect(said.filter((line) => line !== 'unreachable')).toEqual([]);
    event({ type: 'turn-start', turnId: 'typed', text: "What's on", at: new Date().toISOString() });
    event({ type: 'text-delta', turnId: 'typed', text: 'Two meetings. ' });
    event({ type: 'turn-end', turnId: 'typed', reason: 'completed' });
    expect(said.filter((line) => line !== 'unreachable')).toEqual(['Two meetings.']);
  });

  it('reads the whole sentence of a typed answer when spoken words are added to it mid-sentence', async () => {
    const { talk, said, event } = talking([{ turnId: 'typed', seq: 3, added: true }]);
    event({ type: 'turn-start', turnId: 'typed', text: 'fix the tests', at: new Date().toISOString() });
    event({ type: 'text-delta', turnId: 'typed', text: 'The result is ' });
    await talk.heard('and the build?');
    event({ type: 'turn-add', turnId: 'typed', text: 'and the build?', at: new Date().toISOString() });
    event({ type: 'text-delta', turnId: 'typed', text: 'ready. ' });
    event({ type: 'turn-end', turnId: 'typed', reason: 'completed' });
    expect(said).toEqual(['The result is ready.']);
  });

  it('does not hold back a typed answer for a voice that cannot speak, as while muted', () => {
    const { said, reading, event, voice } = talking();
    voice.speaks = false;
    event({ type: 'turn-start', turnId: 'typed', text: 'メモして', at: new Date().toISOString() });
    event({ type: 'text-delta', turnId: 'typed', text: '書きました。' });
    event({ type: 'turn-end', turnId: 'typed', reason: 'completed' });
    expect(said).toEqual([]);
    expect(reading).toEqual([]);
  });

  it('does not read a spoken turn dropped for the words said after it, when its start comes late', async () => {
    const { talk, said, event, clock } = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 3 },
    ]);
    const first = talk.heard("What's on");
    clock.now += 500;
    talk.talking();
    await Promise.all([first, talk.heard('today?')]);
    event({ type: 'turn-start', turnId: 't1', text: "What's on", at: new Date().toISOString() });
    event({ type: 'text-delta', turnId: 't1', text: 'Which day? ' });
    event({ type: 'turn-end', turnId: 't1', reason: 'aborted' });
    event({ type: 'turn-start', turnId: 't2', text: "What's on today?", at: new Date().toISOString() });
    event({ type: 'text-delta', turnId: 't2', text: 'Two meetings. ' });
    expect(said).toEqual(['Two meetings.']);
  });

  it('does not read a report over the user while they are speaking', () => {
    const { talk, said, event } = talking();
    talk.talking();
    event({ type: 'turn-start', turnId: 'w1', text: 'report', work: 'aaaaaaaa', at: new Date().toISOString() });
    event({ type: 'text-delta', turnId: 'w1', text: '終わりました。' });
    event({ type: 'text-end', turnId: 'w1' });
    talk.quiet();
    talk.settled();
    event({ type: 'text-delta', turnId: 'w1', text: '詳しくは窓に出しました。' });
    event({ type: 'turn-end', turnId: 'w1', reason: 'completed' });
    expect(said).toEqual(['詳しくは窓に出しました。']);
  });
});

describe('not talking over the owner', () => {
  function holding() {
    const parts = talking([
      { turnId: 't1', seq: 1 },
      { turnId: 't2', seq: 5 },
    ]);
    const held = { pauses: 0, resumes: 0, holds: false };
    const talk = new Talk({
      now: () => parts.clock.now,
      send: async (text) => {
        parts.sent.push(text);
        return { turnId: parts.sent.length === 1 ? 't1' : 't2', seq: parts.sent.length * 2 };
      },
      abort: async () => {
        parts.done.aborts += 1;
      },
      speak: (text) => {
        parts.said.push(text);
      },
      hush: () => {
        parts.done.hushes += 1;
        held.holds = false;
      },
      pause: () => {
        held.pauses += 1;
      },
      resume: () => {
        held.resumes += 1;
      },
      holds: () => held.holds,
      reading: (turnId, now) => {
        parts.reading.push(`${turnId} ${now}`);
      },
      lines: { unreachable: 'unreachable', answerFailed: 'failed', closedAlready: 'closed' },
    });
    let seq = 100;
    const event = (e: Record<string, unknown>) => {
      seq += 1;
      talk.event({ ...e, seq } as StoredEvent);
    };
    return { ...parts, talk, event, held };
  }

  it('pauses the voice as soon as the owner starts to talk', () => {
    const { talk, held } = holding();
    talk.talking();
    expect(held.pauses).toBe(1);
  });

  it('keeps an answer that comes while the owner talks, and reads it once their talk came to nothing', async () => {
    const { talk, said, event, held } = holding();
    await talk.heard('今日の予定は？', { complete: true });
    talk.talking();
    event({ type: 'text-delta', turnId: 't1', text: '今日は二件あります。' });
    talk.quiet();
    expect(said).toEqual([]);
    talk.settled();
    expect(held.resumes).toBe(1);
    expect(said).toEqual(['今日は二件あります。']);
  });

  it('drops what it kept when the owner said something, and answers both once instead', async () => {
    const { talk, said, sent, event, done } = holding();
    await talk.heard('今日の予定は？', { complete: true });
    talk.talking();
    event({ type: 'text-delta', turnId: 't1', text: '今日は二件あります。' });
    talk.quiet();
    await talk.heard('あ、明日の予定で');
    expect(sent).toEqual(['今日の予定は？', '今日の予定は？\nあ、明日の予定で']);
    expect(done.aborts).toBe(1);
    event({ type: 'text-delta', turnId: 't2', text: '明日は一件です。' });
    expect(said).toEqual(['明日は一件です。']);
  });

  it('drops the sentence the voice paused in when the owner said something', async () => {
    const { talk, said, event, done, held } = holding();
    await talk.heard('今日の予定は？', { complete: true });
    event({ type: 'text-delta', turnId: 't1', text: '今日は二件あります。' });
    expect(said).toEqual(['今日は二件あります。']);
    held.holds = true;
    talk.talking();
    await talk.heard('ちょっと待って');
    expect(done.hushes).toBe(1);
    expect(held.resumes).toBe(1);
  });

  it('goes on reading after a backchannel', async () => {
    const { talk, said, event, done, held } = holding();
    await talk.heard('今日の予定は？', { complete: true });
    event({ type: 'text-delta', turnId: 't1', text: '今日は二件あります。' });
    talk.talking();
    event({ type: 'text-delta', turnId: 't1', text: '一つ目は会議です。' });
    talk.settled();
    expect(done.hushes).toBe(0);
    expect(held.resumes).toBe(1);
    expect(said).toEqual(['今日は二件あります。', '一つ目は会議です。']);
  });

  it('keeps a notice for after the owner is done', async () => {
    const { talk, said, event } = holding();
    await talk.heard('調べて', { complete: true });
    talk.talking();
    event({ type: 'notice', kind: 'failed', message: 'つながりが切れました。' });
    expect(said).toEqual([]);
    talk.settled();
    expect(said).toEqual(['つながりが切れました。']);
  });

  it('drops what it kept when the owner cut Jarvis off', async () => {
    const { talk, said, event, done } = holding();
    await talk.heard('今日の予定は？', { complete: true });
    talk.talking();
    event({ type: 'text-delta', turnId: 't1', text: '今日は二件あります。' });
    talk.cutIn();
    talk.settled();
    expect(done.hushes).toBe(1);
    expect(said).toEqual([]);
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
    talk.quiet();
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
      { space: 'weather', card },
      { space: 'weather', card },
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
    expect(await first).toEqual({ space: 'weather', card: null });
    expect(looked).toEqual([{ space: 'budget', card: null }]);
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
      { space: 'budget', card: null },
      { space: 'todo', card },
    ]);
  });
});
