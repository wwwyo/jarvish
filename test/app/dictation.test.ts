import { describe, expect, it } from 'vitest';

import {
  answerFieldCall,
  carryDictation,
  type Destination,
  dictate,
  type DictationParts,
  type FieldDestination,
  type FieldParts,
  heardGoes,
  isSendCommand,
  JARVIS,
  NO_FIELD,
  sameDestination,
  SECURE_FIELD,
  TERMINAL_FIELD,
  turnGoes,
  withoutFillers,
} from '../../app/dictation.ts';

const slack: FieldDestination = { kind: 'field', app: 'Slack', pid: 41, terminal: false };
const ghostty: FieldDestination = { kind: 'field', app: 'Ghostty', pid: 42, terminal: true };
const password: Destination = { kind: 'secure', app: 'Safari' };

function fakeParts() {
  const typed: [number, string][] = [];
  const returns: number[] = [];
  const parts: DictationParts = {
    type: async (pid, text) => {
      typed.push([pid, text]);
      return true;
    },
    pressReturn: async (pid) => {
      returns.push(pid);
      return true;
    },
  };
  return { parts, typed, returns };
}

describe('"送信" as a voice command', () => {
  it('is the whole utterance only', () => {
    expect(isSendCommand('送信')).toBe(true);
    expect(isSendCommand(' 送信。')).toBe(true);
    expect(isSendCommand('Send.')).toBe(true);
    expect(isSendCommand('メールを送信して')).toBe(false);
    expect(isSendCommand('送信します')).toBe(false);
    expect(isSendCommand('')).toBe(false);
  });

  it('presses Return and types nothing when "送信" is all that was said, in a terminal too', async () => {
    for (const into of [slack, ghostty]) {
      const fake = fakeParts();
      expect(await dictate('送信。', into, [], fake.parts)).toBe('sent');
      expect(fake.returns).toEqual([into.pid]);
      expect(fake.typed).toEqual([]);
    }
  });

  it('types "送信" inside a sentence as words, without Return', async () => {
    const fake = fakeParts();
    expect(await dictate('このメールを送信して', slack, [], fake.parts)).toBe('typed');
    expect(fake.typed).toEqual([[41, 'このメールを送信して']]);
    expect(fake.returns).toEqual([]);
  });

  it('never presses Return for anything else', async () => {
    for (const said of ['明日の会議', 'enter', 'リターン', '改行', 'git push']) {
      const fake = fakeParts();
      await dictate(said, ghostty, [], fake.parts);
      expect(fake.returns).toEqual([]);
      expect(fake.typed).toEqual([[42, said]]);
    }
  });
});

describe('typing into a field', () => {
  it('types what was said with the vocabulary fixed and the fillers dropped, as it is otherwise', async () => {
    const fake = fakeParts();
    const words = [{ word: '風土記', readings: [], mistakes: ['風土期'] }];
    expect(await dictate('えーと 風土期の件', slack, words, fake.parts)).toBe('typed');
    expect(fake.typed).toEqual([[41, '風土記の件']]);
  });

  it('drops fillers only as words of their own', () => {
    expect(withoutFillers('えーと 明日の、あの、会議')).toBe('明日の、会議');
    expect(withoutFillers('um I think uh yes')).toBe('I think yes');
    expect(withoutFillers('あのビルの前')).toBe('あのビルの前');
    expect(withoutFillers('umbrella')).toBe('umbrella');
  });

  it('types nothing when only fillers were said, and says when typing missed', async () => {
    const fake = fakeParts();
    expect(await dictate('えーと', slack, [], fake.parts)).toBe('missed');
    expect(fake.typed).toEqual([]);
    fake.parts.type = async () => false;
    expect(await dictate('こんにちは', slack, [], fake.parts)).toBe('missed');
  });
});

describe('where a turn goes', () => {
  it('goes to Jarvis when dictation is off or nothing takes words', () => {
    expect(heardGoes(slack, false)).toBe('jarvis');
    expect(heardGoes(JARVIS, true)).toBe('jarvis');
    expect(heardGoes(slack, true)).toBe('field');
    expect(heardGoes(password, true)).toBe('nowhere');
  });

  it('goes nowhere when a password field is in front now, whatever was in front at the start', () => {
    expect(turnGoes(slack, password, true)).toBe('nowhere');
    expect(turnGoes(JARVIS, password, true)).toBe('nowhere');
    expect(turnGoes(password, JARVIS, true)).toBe('nowhere');
    expect(turnGoes(slack, JARVIS, true)).toBe('field');
  });

  it('tells destinations apart by kind, app and process', () => {
    expect(sameDestination(JARVIS, { kind: 'jarvis' })).toBe(true);
    expect(sameDestination(slack, { ...slack })).toBe(true);
    expect(sameDestination(slack, { ...slack, pid: 7 })).toBe(false);
    expect(sameDestination(password, { kind: 'secure', app: 'Chrome' })).toBe(false);
    expect(sameDestination(password, JARVIS)).toBe(false);
  });
});

describe('the dictation choice kept in the app before it moved to the wrapper', () => {
  function storage(value: string | null) {
    const kept = new Map<string, string>(value === null ? [] : [['jarvis-dictation', value]]);
    return {
      kept,
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, next: string) => void kept.set(key, next),
      removeItem: (key: string) => void kept.delete(key),
    };
  }

  it('carries an off to the wrapper, then forgets it', async () => {
    const saved: boolean[] = [];
    const kept = storage('off');
    await carryDictation(async (on) => (saved.push(on), true), kept);
    expect(saved).toEqual([false]);
    expect(kept.kept.size).toBe(0);
  });

  it('keeps the off for the next try when the wrapper did not take it', async () => {
    const kept = storage('off');
    await carryDictation(async () => false, kept);
    expect(kept.kept.get('jarvis-dictation')).toBe('off');
  });

  it('forgets an on without asking the wrapper, which is on by default', async () => {
    const saved: boolean[] = [];
    const kept = storage('on');
    await carryDictation(async (on) => (saved.push(on), true), kept);
    expect(saved).toEqual([]);
    expect(kept.kept.size).toBe(0);
  });
});

describe("the panel's answer when Jarvis reads or rewrites the field", () => {
  function parts(destination: Destination, calls: string[] = []): FieldParts {
    return {
      destination: async () => destination,
      read: async () => {
        calls.push('read');
        return { app: 'Slack', pid: 41, text: '下書き' };
      },
      replace: async (pid, expected, text) => {
        calls.push(`replace ${pid} ${expected} ${text}`);
        return 'changed';
      },
    };
  }

  it('never reads a password field or a terminal', async () => {
    const calls: string[] = [];
    expect(await answerFieldCall({ method: 'read' }, parts(password, calls))).toEqual({ error: SECURE_FIELD });
    expect(await answerFieldCall({ method: 'read' }, parts(ghostty, calls))).toEqual({ error: TERMINAL_FIELD });
    expect(calls).toEqual([]);
    expect(await answerFieldCall({ method: 'read' }, parts(slack))).toEqual({
      read: { app: 'Slack', pid: 41, text: '下書き' },
    });
  });

  it('still asks the native side when no field looks focused, so it can say why', async () => {
    const none: FieldParts = { ...parts(JARVIS), read: async () => null };
    expect(await answerFieldCall({ method: 'read' }, none)).toEqual({ error: NO_FIELD });
    const untrusted: FieldParts = { ...parts(JARVIS), read: () => Promise.reject(new Error('needs accessibility')) };
    expect(await answerFieldCall({ method: 'read' }, untrusted)).toEqual({ error: 'needs accessibility' });
  });

  it('passes the rewrite to the native side and answers with its word, or with its error', async () => {
    const calls: string[] = [];
    const call = { method: 'replace', pid: 41, expected: '下書き', text: '清書' } as const;
    expect(await answerFieldCall(call, parts(slack, calls))).toEqual({ replaced: 'changed' });
    expect(calls).toEqual(['replace 41 下書き 清書']);
    const failing: FieldParts = {
      ...parts(slack),
      read: () => Promise.reject('The field holds more than 200000 characters.'),
    };
    expect(await answerFieldCall({ method: 'read' }, failing)).toEqual({
      error: 'The field holds more than 200000 characters.',
    });
  });
});
