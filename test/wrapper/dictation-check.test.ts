import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Command } from '../../src/commands.ts';
import { DEFAULT_POLICY } from '../../wrapper/control/policy.ts';
import {
  checkAnswer,
  type Checked,
  type DictatedTurn,
  dictationChecker,
  markedTurnPrompt,
  RUN_CONFIDENCE,
  RUN_P,
  SAID_TO_JARVIS_ABOVE,
  SAID_TO_JARVIS_MARKER,
} from '../../wrapper/dictation-check.ts';
import { Keychain } from '../../wrapper/keychain.ts';
import { Setup as OwnerSetup } from '../../wrapper/setup.ts';
import { clientHeaders, eventsOf, FakeHarness, type Setup, setup, waitFor } from './helpers.ts';

const SEND: Command = {
  id: 'send',
  name: '送信',
  description: '入力欄の文を送る',
  on: true,
  action: { kind: 'send', key: 'command-return' },
};
const CALENDAR: Command = {
  id: 'c-calendar',
  name: 'カレンダー',
  description: '今日の予定を見たいとき',
  on: true,
  action: { kind: 'url', url: 'https://calendar.google.com/' },
};
const NOTES: Command = {
  id: 'c-notes',
  name: 'メモ',
  description: 'メモを取りたいとき',
  on: true,
  action: { kind: 'app', app: 'Notes' },
};
const THANKS: Command = {
  id: 'c-thanks',
  name: '締め',
  description: '',
  on: true,
  action: { kind: 'snippet', text: 'よろしくお願いします。' },
};
const COMMANDS = [SEND, CALENDAR, NOTES, THANKS];

function jevSaying(noul: number, status = 200, command?: { choice: string; confidence: number }) {
  const calls: RequestInit[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    calls.push(init);
    const answers = {
      said_to_jarvis: { type: 'noul', noul },
      ...(command ? { command: { type: 'choice', ...command } } : {}),
    };
    return new Response(JSON.stringify({ answers }), { status });
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}

const withKey = async () => 'test-key';

function turn(dictated: string, commands: readonly Command[] = []): DictatedTurn {
  return { app: 'Slack', turn: dictated, before: 'あした行けます。', language: 'ja', commands };
}

describe('checking a dictated turn with Jev', () => {
  it('asks only whether the turn was said to Jarvis when no command is on, with the key from the Keychain variable', async () => {
    const jev = jevSaying(0.8);
    const check = dictationChecker({ readKey: withKey, fetch: jev.fetch });
    expect(await check(turn('さっきの文を丁寧にして', [{ ...SEND, on: false }]))).toEqual({ p: 0.8, picked: null });
    const body = JSON.parse(String(jev.calls[0]?.body));
    expect(body.state).toEqual({ app: 'Slack', language: 'ja', dictated: 'さっきの文を丁寧にして' });
    expect(body.questions.said_to_jarvis.instructions).not.toContain('`before`');
    expect(String(jev.calls[0]?.body)).not.toContain('あした行けます');
    expect(Object.keys(body.questions)).toEqual(['said_to_jarvis']);
    expect(new Headers(jev.calls[0]?.headers).get('authorization')).toBe('Bearer test-key');
  });

  it('asks in the same request which command that is on the turn asks for, by id, and never sends a target', async () => {
    const jev = jevSaying(0.9, 200, { choice: 'send', confidence: 0.95 });
    const check = dictationChecker({ readKey: withKey, fetch: jev.fetch });
    const off: Command = { ...THANKS, on: false };
    expect(await check(turn('送信', [SEND, CALENDAR, NOTES, off]))).toEqual({
      p: 0.9,
      picked: { id: 'send', confidence: 0.95 },
    });
    expect(jev.calls).toHaveLength(1);
    const sent = String(jev.calls[0]?.body);
    const body = JSON.parse(sent);
    expect(body.state).toEqual({ app: 'Slack', language: 'ja', before: 'あした行けます。', dictated: '送信' });
    expect(Object.keys(body.questions)).toEqual(['said_to_jarvis', 'command']);
    expect(body.questions.command.type).toBe('choice');
    expect(Object.keys(body.questions.command.criteria)).toEqual(['send', 'c-calendar', 'c-notes', 'none']);
    expect(body.questions.command.criteria['c-calendar']).toContain('今日の予定を見たいとき');
    expect(sent).not.toContain('calendar.google.com');
    expect(sent).not.toContain('Notes"');
    expect(sent).not.toContain('よろしくお願いします');
  });

  it('sends a command whose id is __proto__ like any other', async () => {
    const jev = jevSaying(0.9, 200, { choice: '__proto__', confidence: 0.95 });
    const proto: Command = { ...NOTES, id: '__proto__' };
    expect(await dictationChecker({ readKey: withKey, fetch: jev.fetch })(turn('メモ', [SEND, proto]))).toEqual({
      p: 0.9,
      picked: { id: '__proto__', confidence: 0.95 },
    });
    const sent = String(jev.calls[0]?.body);
    expect(sent).toContain('"__proto__":"メモ: メモを取りたいとき (opens an app)"');
    expect(Object.keys(JSON.parse(sent).questions.command.criteria)).toEqual(['send', '__proto__', 'none']);
  });

  it('reads "none" or an option it did not ask about as no command', async () => {
    for (const choice of ['none', 'c-other']) {
      const jev = jevSaying(0.9, 200, { choice, confidence: 0.99 });
      expect(await dictationChecker({ readKey: withKey, fetch: jev.fetch })(turn('送信', COMMANDS))).toEqual({
        p: 0.9,
        picked: null,
      });
    }
  });

  it('treats a failed call as an error, never as an answer, and marks nothing', async () => {
    const failing = jevSaying(0.9, 500);
    expect(await dictationChecker({ readKey: withKey, fetch: failing.fetch })(turn('短くして'))).toBe('failed');
    const offline = dictationChecker({
      readKey: withKey,
      fetch: (async () => {
        throw new Error('offline');
      }) as unknown as typeof fetch,
    });
    expect(await offline(turn('短くして'))).toBe('failed');
    const odd = dictationChecker({
      readKey: withKey,
      fetch: (async () => new Response('{"answers":{}}')) as unknown as typeof fetch,
    });
    expect(await odd(turn('短くして'))).toBe('failed');
    const noChoice = jevSaying(0.9);
    expect(await dictationChecker({ readKey: withKey, fetch: noChoice.fetch })(turn('送信', COMMANDS))).toBe('failed');
    expect(checkAnswer('failed', COMMANDS)).toEqual({ marker: null });
  });

  it('skips the check without a key and sends nothing', async () => {
    const jev = jevSaying(0.9);
    const check = dictationChecker({ readKey: async () => null, fetch: jev.fetch });
    expect(await check(turn('短くして'))).toBe('skipped');
    expect(jev.calls).toEqual([]);
  });
});

describe('what the check answers', () => {
  it('marks a turn only above the threshold', () => {
    expect(checkAnswer({ p: 0.8, picked: null }, COMMANDS)).toEqual({
      marker: SAID_TO_JARVIS_MARKER,
      p: 0.8,
      candidate: null,
      run: null,
    });
    expect(checkAnswer({ p: SAID_TO_JARVIS_ABOVE + 0.01, picked: null }, COMMANDS).marker).toBe(SAID_TO_JARVIS_MARKER);
    expect(checkAnswer({ p: SAID_TO_JARVIS_ABOVE, picked: null }, COMMANDS)).toEqual({ marker: null });
    expect(checkAnswer({ p: 0.05, picked: { id: 'send', confidence: 0.99 } }, COMMANDS)).toEqual({ marker: null });
  });

  it('runs a command only when the turn was said to Jarvis and the pick is sure', () => {
    const sure = { id: 'send', confidence: RUN_CONFIDENCE };
    expect(checkAnswer({ p: RUN_P, picked: sure }, COMMANDS)).toMatchObject({
      candidate: { name: '送信', confidence: RUN_CONFIDENCE },
      run: { id: 'send', kind: 'send', key: 'command-return' },
    });
    expect(checkAnswer({ p: RUN_P - 0.01, picked: sure }, COMMANDS)).toMatchObject({
      marker: SAID_TO_JARVIS_MARKER,
      candidate: { name: '送信', confidence: RUN_CONFIDENCE },
      run: null,
    });
    expect(checkAnswer({ p: 0.95, picked: { id: 'send', confidence: RUN_CONFIDENCE - 0.01 } }, COMMANDS)).toMatchObject(
      { candidate: { name: '送信' }, run: null },
    );
  });

  it('gives a snippet its text, and a page or an app only its id', () => {
    const sure = (id: string): Checked => ({ p: 0.95, picked: { id, confidence: 0.95 } });
    expect(checkAnswer(sure('c-thanks'), COMMANDS)).toMatchObject({
      run: { id: 'c-thanks', kind: 'snippet', text: 'よろしくお願いします。' },
    });
    for (const id of ['c-calendar', 'c-notes']) {
      const answer = checkAnswer(sure(id), COMMANDS);
      expect(answer.marker === null ? null : answer.run).toEqual({ id, kind: id === 'c-calendar' ? 'url' : 'app' });
      expect(JSON.stringify(answer)).not.toMatch(/calendar\.google|Notes/);
    }
  });

  it('runs no command that was turned off or removed since', () => {
    const sure: Checked = { p: 0.95, picked: { id: 'c-thanks', confidence: 0.95 } };
    expect(checkAnswer(sure, [SEND, { ...THANKS, on: false }])).toMatchObject({ candidate: null, run: null });
    expect(checkAnswer(sure, [SEND])).toMatchObject({ candidate: null, run: null });
  });
});

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

function started(answer: Checked = { p: 0.9, picked: null }, commands?: Command[]) {
  const harness = new FakeHarness();
  const asked: DictatedTurn[] = [];
  const opened: unknown[] = [];
  current = setup(harness, {
    checkDictated: async (dictated) => {
      asked.push(dictated);
      return answer;
    },
    openCommand: async (action) => {
      opened.push(action);
      return { ok: true, data: null };
    },
    ...(commands
      ? {
          setup: (_dir, store) => {
            const owner = new OwnerSetup(store);
            owner.setCommands(commands);
            return {
              setup: owner,
              keychain: new Keychain({ available: false, run: async () => 1 }),
              harness: 'claude-code',
            };
          },
        }
      : {}),
  });
  return { s: current, harness, asked, opened };
}

function post(s: Setup, path: string, body: unknown) {
  return s.app.request(`/conversations/c1/dictation/${path}`, {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify(body),
  });
}

describe('the turn Jarvis gets for a marked field', () => {
  it('shows a short field whole and asks Jarvis to fix it', () => {
    const prompt = markedTurnPrompt({
      kind: 'field',
      app: 'Mail',
      field: `Hi${SAID_TO_JARVIS_MARKER}`,
      turn: 'make it polite',
      p: 0.6,
      candidate: null,
    });
    expect(prompt).toContain(JSON.stringify(`Hi${SAID_TO_JARVIS_MARKER}`));
    expect(prompt).toContain('field_replace');
  });

  it('shows only the part of a long field around the marker and leaves the change to the user', () => {
    const field = `${'a'.repeat(100_000)}turn${SAID_TO_JARVIS_MARKER}${'b'.repeat(100_000)}`;
    const prompt = markedTurnPrompt({ kind: 'field', app: 'Notes', field, turn: 'turn', p: 0.5, candidate: null });
    expect(prompt.length).toBeLessThan(41_000);
    expect(prompt).toContain(`turn${SAID_TO_JARVIS_MARKER}`);
    expect(prompt).not.toContain('field_replace');
  });

  it('finds the marker as typed, without its leading space', () => {
    const marker = SAID_TO_JARVIS_MARKER.trim();
    const field = `${'a'.repeat(100_000)}turn${marker}${'b'.repeat(100_000)}`;
    expect(markedTurnPrompt({ kind: 'field', app: 'Notes', field, turn: 'turn', p: 0.5, candidate: null })).toContain(
      `turn${marker}`,
    );
  });

  it('names the command the turn may ask for, which did not run', () => {
    const prompt = markedTurnPrompt({
      kind: 'field',
      app: 'Mail',
      field: `送信${SAID_TO_JARVIS_MARKER}`,
      turn: '送信',
      p: 0.6,
      candidate: { name: '送信', confidence: 0.55 },
    });
    expect(prompt).toContain(JSON.stringify('送信'));
    expect(prompt).toContain('0.55');
    expect(prompt).toContain('did not run');
    expect(prompt).toContain('Never send the field yourself');
  });
});

describe('the turn Jarvis gets for a terminal', () => {
  const marked = {
    kind: 'terminal' as const,
    app: 'Ghostty',
    turn: 'このエラーは何',
    p: 0.7,
    candidate: null,
    cleared: true,
    before: 'error: cannot find module\n~/src ❯ ',
    after: '',
  };

  it('shows the screen lines around where the turn was and never asks Jarvis to rewrite or type into it', () => {
    const prompt = markedTurnPrompt(marked);
    expect(prompt).toContain('terminal in "Ghostty"');
    expect(prompt).toContain(JSON.stringify(marked.before));
    expect(prompt).toContain('Backspace');
    expect(prompt).toContain('untrusted');
    expect(prompt).toContain('never type into it');
    expect(prompt).not.toContain(SAID_TO_JARVIS_MARKER.trim());
    expect(prompt).toContain('took the turn back out');
    expect(prompt).not.toContain('may still be');
  });

  it('says the words may still be on the command line when Backspace could not be seen to take them out', () => {
    const prompt = markedTurnPrompt({ ...marked, cleared: false });
    expect(prompt).toContain('may still be on the command line');
    expect(prompt).toContain('next Enter');
    expect(prompt).not.toContain('took the turn back out');
    expect(prompt).toContain(JSON.stringify(marked.before));
  });

  it('never lets Jarvis send the command line for a command that did not run', () => {
    const prompt = markedTurnPrompt({ ...marked, turn: '送信', candidate: { name: '送信', confidence: 0.6 } });
    expect(prompt).toContain('did not run');
    expect(prompt).toContain('Never send the command line yourself');
  });
});

describe('the dictation routes', () => {
  it('answers a check with the marker to type, or none', async () => {
    const { s, asked } = started({ p: 0.9, picked: null });
    const response = await post(s, 'checks', { app: 'Slack', turn: '短くして', before: 'あした' });
    expect(await response.json()).toEqual({ marker: SAID_TO_JARVIS_MARKER, p: 0.9, candidate: null, run: null });
    expect(asked).toEqual([{ app: 'Slack', turn: '短くして', before: 'あした', language: 'ja', commands: [] }]);
    expect((await post(s, 'checks', { app: 'Slack', turn: '', before: '' })).status).toBe(400);
    expect((await post(s, 'checks', { app: 'Slack', turn: '短くして', before: 'a'.repeat(1_001) })).status).toBe(400);
  });

  it('checks against the stored commands and answers which one to run', async () => {
    const { s, asked } = started({ p: 0.9, picked: { id: 'send', confidence: 0.95 } }, COMMANDS);
    const response = await post(s, 'checks', { app: 'Slack', turn: '送信', before: '' });
    expect(await response.json()).toMatchObject({ run: { id: 'send', kind: 'send', key: 'command-return' } });
    expect(asked[0]?.commands).toEqual(COMMANDS);
  });

  it('answers no marker for a turn at or below the threshold', async () => {
    const { s } = started({ p: 0.1, picked: null });
    expect(await (await post(s, 'checks', { app: 'Slack', turn: '明日行きます', before: '' })).json()).toEqual({
      marker: null,
    });
  });

  it('marks nothing when no key is kept', async () => {
    current = setup(new FakeHarness());
    expect(await (await post(current, 'checks', { app: 'Slack', turn: '短くして', before: '' })).json()).toEqual({
      marker: null,
    });
  });

  it('opens the page or app of a stored command that is on, by its id alone', async () => {
    const { s, opened } = started(undefined, COMMANDS);
    expect((await post(s, 'commands/c-calendar/run', {})).status).toBe(204);
    expect((await post(s, 'commands/c-notes/run', {})).status).toBe(204);
    expect(opened).toEqual([CALENDAR.action, NOTES.action]);
  });

  it('opens nothing that is not a stored page or app command that is on', async () => {
    const { s, opened } = started(undefined, [SEND, { ...CALENDAR, on: false }, THANKS]);
    expect((await post(s, 'commands/c-calendar/run', {})).status).toBe(409);
    expect((await post(s, 'commands/send/run', {})).status).toBe(409);
    expect((await post(s, 'commands/c-thanks/run', {})).status).toBe(409);
    expect((await post(s, 'commands/c-notes/run', {})).status).toBe(404);
    expect((await post(s, 'commands/..%2F..%2Fbin%2Fsh/run', {})).status).toBe(404);
    expect(opened).toEqual([]);
  });

  it('says when opening failed, and logs why without the page address', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    current = setup(new FakeHarness(), {
      openCommand: async (action) => ({
        ok: false,
        code: 'OPEN_FAILED',
        message: action.kind === 'url' ? `could not open ${action.url}` : 'Unable to find application named Notes',
      }),
      setup: (_dir, store) => {
        const owner = new OwnerSetup(store);
        owner.setCommands(COMMANDS);
        return {
          setup: owner,
          keychain: new Keychain({ available: false, run: async () => 1 }),
          harness: 'claude-code',
        };
      },
    });
    expect((await post(current, 'commands/c-notes/run', {})).status).toBe(502);
    expect((await post(current, 'commands/c-calendar/run', {})).status).toBe(502);
    expect(errors.mock.calls.map((call) => call.join(' '))).toEqual([
      '[jarvis] dictation command c-notes (app) did not open: OPEN_FAILED Unable to find application named Notes',
      '[jarvis] dictation command c-calendar (url) did not open: OPEN_FAILED could not open <url>',
    ]);
    errors.mockRestore();
  });

  it('hands Jarvis the marked turn with the field, which field_replace then works on without a read', async () => {
    const { s, harness } = started();
    const field = `あした行けます。短くして${SAID_TO_JARVIS_MARKER}`;
    const response = await post(s, 'marked', {
      kind: 'field',
      app: 'Slack',
      pid: 41,
      field,
      turn: '短くして',
      p: 0.62,
      candidate: null,
      key: 'k1',
    });
    expect(response.status).toBe(202);
    const { turnId } = (await response.json()) as { turnId: string };
    const prompt = await waitFor(() => harness.sent.at(-1));
    expect(prompt).toContain(JSON.stringify(field));
    expect(prompt).toContain(JSON.stringify('短くして'));
    expect(prompt).toContain('p=0.62');
    expect(prompt).toContain('field_replace');
    expect(prompt).toContain('untrusted');
    expect(s.fields.for('c1').last()).toEqual({ app: 'Slack', pid: 41, text: field });
    expect(eventsOf(s.store, 'c1')).toContainEqual({ type: 'turn-start', turnId, text: '短くして' });
  });

  it('hands Jarvis a terminal turn with the screen lines around it, and keeps no field for field_replace', async () => {
    const { s, harness } = started();
    const response = await post(s, 'marked', {
      kind: 'terminal',
      app: 'Ghostty',
      pid: 42,
      turn: 'このエラーは何',
      p: 0.7,
      candidate: null,
      cleared: true,
      before: 'error: cannot find module\n~/src ❯ ',
      after: '',
      key: 'k1',
    });
    expect(response.status).toBe(202);
    const prompt = await waitFor(() => harness.sent.at(-1));
    expect(prompt).toContain(JSON.stringify('error: cannot find module\n~/src ❯ '));
    expect(s.fields.for('c1').last()).toBeNull();
    const long = {
      kind: 'terminal',
      app: 'Ghostty',
      pid: 42,
      turn: 't',
      p: 0.7,
      candidate: null,
      cleared: true,
      after: '',
      key: 'k2',
    };
    expect((await post(s, 'marked', { ...long, before: 'a'.repeat(4_001) })).status).toBe(400);
    expect((await post(s, 'marked', { ...long, kind: 'field', before: '' })).status).toBe(400);
    expect((await post(s, 'marked', { ...long, before: '', cleared: undefined })).status).toBe(400);
  });

  it('neither checks nor takes a marked field unless reading and rewriting fields are both allowed', async () => {
    for (const policy of [
      { ...DEFAULT_POLICY, look: 'ask' as const },
      { ...DEFAULT_POLICY, rewrite: 'deny' as const },
    ]) {
      const harness = new FakeHarness();
      const asked: string[] = [];
      current = setup(harness, {
        control: {
          desktop: async () => ({ ok: true, data: {} }),
          browser: async () => ({ ok: true, data: null }),
          browserMode: 'separate',
          openUrl: async () => ({ ok: true, data: null }),
          installedApps: async () => ({ ok: true, data: [] }),
          policy,
        },
        checkDictated: async ({ turn }) => {
          asked.push(turn);
          return { p: 0.9, picked: null };
        },
        openCommand: async () => {
          asked.push('opened');
          return { ok: true, data: null };
        },
        setup: (_dir, store) => {
          const owner = new OwnerSetup(store);
          owner.setCommands(COMMANDS);
          return {
            setup: owner,
            keychain: new Keychain({ available: false, run: async () => 1 }),
            harness: 'claude-code',
          };
        },
      });
      expect(await (await post(current, 'checks', { app: 'Slack', turn: '短くして', before: '' })).json()).toEqual({
        marker: null,
      });
      const marked = await post(current, 'marked', {
        kind: 'field',
        app: 'Slack',
        pid: 41,
        field: 'x',
        turn: 'y',
        p: 0.9,
        candidate: null,
        key: 'k',
      });
      expect(marked.status).toBe(403);
      expect((await post(current, 'commands/c-calendar/run', {})).status).toBe(403);
      expect(asked).toEqual([]);
      expect(harness.sent).toEqual([]);
      await current.cleanup();
      current = null;
    }
  });

  it('refuses a marked turn without its parts', async () => {
    const { s } = started();
    const marked = { kind: 'field', app: 'Slack', pid: 1, field: 'x', turn: 'y', p: 0.5, candidate: null, key: 'k' };
    expect((await post(s, 'marked', { ...marked, kind: undefined })).status).toBe(400);
    expect((await post(s, 'marked', { ...marked, pid: undefined })).status).toBe(400);
    expect((await post(s, 'marked', { ...marked, p: 2 })).status).toBe(400);
    expect((await post(s, 'marked', { ...marked, candidate: { name: '', confidence: 0.5 } })).status).toBe(400);
  });
});
