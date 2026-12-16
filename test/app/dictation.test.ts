import { describe, expect, it } from 'vitest';

import {
  answerFieldCall,
  carryDictation,
  type Destination,
  dictate,
  DictationKey,
  type DictationParts,
  type FieldDestination,
  type FieldParts,
  heardShown,
  JARVIS,
  NO_FIELD,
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
  const parts: DictationParts = {
    type: async (pid, text) => {
      typed.push([pid, text]);
      return true;
    },
  };
  return { parts, typed };
}

describe('"送信" and other command words', () => {
  it('are typed like any other words; the check decides whether they run a command', async () => {
    for (const said of ['送信', 'Send.', 'このメールを送信して']) {
      const fake = fakeParts();
      expect(await dictate(said, slack, fake.parts)).toBe('typed');
      expect(fake.typed).toEqual([[41, said]]);
    }
    const fake = fakeParts();
    expect(await dictate('送信', ghostty, fake.parts)).toBe('typed');
    expect(fake.typed).toEqual([[42, '送信']]);
  });
});

describe('typing into a field', () => {
  it('types what was heard with the fillers dropped, as it is otherwise', async () => {
    const fake = fakeParts();
    expect(await dictate('えーと 風土記の件', slack, fake.parts)).toBe('typed');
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
    expect(await dictate('えーと', slack, fake.parts)).toBe('missed');
    expect(fake.typed).toEqual([]);
    fake.parts.type = async () => false;
    expect(await dictate('こんにちは', slack, fake.parts)).toBe('missed');
  });
});

describe('where a turn goes', () => {
  it('goes to Jarvis unless the key was held, and never into a password field', () => {
    expect(turnGoes(null, true)).toBe('jarvis');
    expect(turnGoes(slack, false)).toBe('jarvis');
    expect(turnGoes(JARVIS, true)).toBe('jarvis');
    expect(turnGoes(slack, true)).toBe('field');
    expect(turnGoes(password, true)).toBe('nowhere');
  });
});

describe('the words heard so far in the notch', () => {
  it('shows them when the turn goes to Jarvis, with or without the key', () => {
    expect(heardShown('明日の予定', null, true)).toBe('明日の予定');
    expect(heardShown('明日の予定', JARVIS, true)).toBe('明日の予定');
    expect(heardShown('明日の予定', slack, false)).toBe('明日の予定');
  });

  it('hides them while they are dictated into a field, or held back from a password field', () => {
    expect(heardShown('明日の予定', slack, true)).toBeNull();
    expect(heardShown('明日の予定', { kind: 'secure', app: 'Safari' }, true)).toBeNull();
  });

  it('hides them until the app says where a turn begun with the key goes', () => {
    expect(heardShown('明日の予定', 'unsettled', true)).toBeNull();
    expect(heardShown('明日の予定', 'unsettled', false)).toBe('明日の予定');
  });

  it('shows nothing for no words', () => {
    expect(heardShown('', null, true)).toBeNull();
  });
});

describe('the dictation key over a turn', () => {
  const held = Promise.resolve<Destination>(slack);

  it('leaves a turn said without the key to Jarvis', () => {
    const key = new DictationKey(500);
    key.started(1_000);
    expect(key.ended()).toBeNull();
  });

  it('dictates a turn begun with the key down', () => {
    const key = new DictationKey(500);
    key.pressed(held);
    key.started(1_000);
    key.released(2_000);
    expect(key.ended()).toBe(held);
  });

  it('dictates a turn the key went down in after it began', () => {
    const key = new DictationKey(500);
    key.started(1_000);
    key.pressed(held);
    key.released(1_500);
    expect(key.ended()).toBe(held);
  });

  it('dictates a turn heard to begin just after the key came up, and not one begun later', () => {
    const key = new DictationKey(500);
    key.pressed(held);
    key.released(1_000);
    key.started(1_400);
    expect(key.ended()).toBe(held);
    key.started(1_600);
    expect(key.ended()).toBeNull();
  });

  it('keeps the key a turn began with when speech resumes after a pause in it', () => {
    const key = new DictationKey(500);
    key.pressed(held);
    key.started(1_000);
    key.released(1_500);
    key.started(3_000);
    expect(key.ended()).toBe(held);
  });

  it('drops a turn cut off with its voice session, so the first turn of the next one without the key goes to Jarvis', () => {
    const key = new DictationKey(500);
    key.pressed(held);
    key.started(1_000);
    key.released(1_200);
    key.cut();
    key.started(1_300);
    expect(key.ended()).toBeNull();
  });

  it('keeps a key still held across a cut voice session for the next turn', () => {
    const key = new DictationKey(500);
    key.pressed(held);
    key.started(1_000);
    key.cut();
    key.started(2_000);
    expect(key.ended()).toBe(held);
  });

  it('dictates every turn said while the key stays down, however many there are', () => {
    const key = new DictationKey(500);
    key.pressed(held);
    for (const at of [1_000, 3_000, 5_000]) {
      key.started(at);
      expect(key.ended()).toBe(held);
    }
    key.released(6_000);
    key.started(7_000);
    expect(key.ended()).toBeNull();
  });

  it('knows where a turn begun with the key goes once the app answers, until it ends', async () => {
    const key = new DictationKey(500);
    expect(key.heading()).toBeNull();
    key.pressed(held);
    key.started(1_000);
    expect(key.heading()).toBe('unsettled');
    await held;
    expect(key.heading()).toBe(slack);
    key.released(1_500);
    expect(key.heading()).toBe(slack);
    key.ended();
    expect(key.heading()).toBeNull();
  });

  it('forgets the key once a turn ends, so the next turn without it goes to Jarvis', () => {
    const key = new DictationKey(500);
    key.pressed(held);
    key.started(1_000);
    key.released(1_200);
    expect(key.ended()).toBe(held);
    key.started(5_000);
    expect(key.ended()).toBeNull();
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
      selected: async (pid, bounds) => {
        calls.push(`selected ${pid} ${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}`);
        return pid === 41 ? '選んだ文' : null;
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

  it('reads the selection of the app and window the wrapper names, whatever has the keyboard focus', async () => {
    const calls: string[] = [];
    const bounds = { x: 100, y: 50, width: 800, height: 600 };
    expect(await answerFieldCall({ method: 'selected', pid: 41, bounds }, parts(password, calls))).toEqual({
      selected: '選んだ文',
    });
    expect(await answerFieldCall({ method: 'selected', pid: 7, bounds }, parts(slack, calls))).toEqual({
      selected: null,
    });
    expect(calls).toEqual(['selected 41 100,50 800x600', 'selected 7 100,50 800x600']);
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
