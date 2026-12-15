import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Command } from '../../src/commands.ts';
import { Keychain } from '../../wrapper/keychain.ts';
import { Setup as OwnerSetup } from '../../wrapper/setup.ts';
import {
  type Checked,
  commandChecker,
  commandToRun,
  RUN_CONFIDENCE,
  type SaidTurn,
} from '../../wrapper/voice-commands.ts';
import { clientHeaders, FakeHarness, type Setup, setup } from './helpers.ts';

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

function jevPicking(command?: { choice: string; confidence: number }, status = 200) {
  const calls: RequestInit[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    calls.push(init);
    const answers = command ? { command: { type: 'choice', ...command } } : {};
    return new Response(JSON.stringify({ answers }), { status });
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}

const withKey = async () => 'test-key';

function said(words: string, commands: readonly Command[] = COMMANDS): SaidTurn {
  return { said: words, language: 'ja', commands };
}

describe('checking a turn said to Jarvis against the commands with Jev', () => {
  it('asks which command that is on the turn asks for, by id, with the key from the Keychain secret and never a target', async () => {
    const jev = jevPicking({ choice: 'send', confidence: 0.95 });
    const check = commandChecker({ readKey: withKey, fetch: jev.fetch });
    const off: Command = { ...THANKS, on: false };
    expect(await check(said('送信', [SEND, CALENDAR, NOTES, off]))).toEqual({
      picked: { id: 'send', confidence: 0.95 },
    });
    expect(jev.calls).toHaveLength(1);
    const sent = String(jev.calls[0]?.body);
    const body = JSON.parse(sent);
    expect(body.state).toEqual({ language: 'ja', said: '送信' });
    expect(Object.keys(body.questions)).toEqual(['command']);
    expect(body.questions.command.type).toBe('choice');
    expect(Object.keys(body.questions.command.criteria)).toEqual(['send', 'c-calendar', 'c-notes', 'none']);
    expect(body.questions.command.criteria['c-calendar']).toContain('今日の予定を見たいとき');
    expect(sent).not.toContain('calendar.google.com');
    expect(sent).not.toContain('Notes"');
    expect(sent).not.toContain('よろしくお願いします');
    expect(new Headers(jev.calls[0]?.headers).get('authorization')).toBe('Bearer test-key');
  });

  it('sends a command whose id is __proto__ like any other', async () => {
    const jev = jevPicking({ choice: '__proto__', confidence: 0.95 });
    const proto: Command = { ...NOTES, id: '__proto__' };
    expect(await commandChecker({ readKey: withKey, fetch: jev.fetch })(said('メモ', [SEND, proto]))).toEqual({
      picked: { id: '__proto__', confidence: 0.95 },
    });
    expect(String(jev.calls[0]?.body)).toContain('"__proto__":"メモ: メモを取りたいとき (opens an app)"');
  });

  it('reads "none" or an option it did not ask about as no command', async () => {
    for (const choice of ['none', 'c-other']) {
      const jev = jevPicking({ choice, confidence: 0.99 });
      expect(await commandChecker({ readKey: withKey, fetch: jev.fetch })(said('送信'))).toEqual({ picked: null });
    }
  });

  it('treats a failed call as an error, never as an answer', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await commandChecker({ readKey: withKey, fetch: jevPicking(undefined, 500).fetch })(said('送信'))).toBe(
      'failed',
    );
    const offline = commandChecker({
      readKey: withKey,
      fetch: (async () => {
        throw new Error('offline');
      }) as unknown as typeof fetch,
    });
    expect(await offline(said('送信'))).toBe('failed');
    expect(await commandChecker({ readKey: withKey, fetch: jevPicking().fetch })(said('送信'))).toBe('failed');
    errors.mockRestore();
  });

  it('asks nothing without a key or without a command that is on', async () => {
    const jev = jevPicking({ choice: 'send', confidence: 0.95 });
    expect(await commandChecker({ readKey: async () => null, fetch: jev.fetch })(said('送信'))).toBe('skipped');
    const offOnly = said('送信', [{ ...SEND, on: false }]);
    expect(await commandChecker({ readKey: withKey, fetch: jev.fetch })(offOnly)).toBe('skipped');
    expect(jev.calls).toEqual([]);
  });
});

describe('the command a check runs', () => {
  it('runs a command only when the pick is sure', () => {
    expect(commandToRun({ picked: { id: 'send', confidence: RUN_CONFIDENCE } }, COMMANDS)).toEqual({
      id: 'send',
      kind: 'send',
      key: 'command-return',
    });
    expect(commandToRun({ picked: { id: 'send', confidence: RUN_CONFIDENCE - 0.01 } }, COMMANDS)).toBeNull();
    expect(commandToRun({ picked: null }, COMMANDS)).toBeNull();
    expect(commandToRun('failed', COMMANDS)).toBeNull();
    expect(commandToRun('skipped', COMMANDS)).toBeNull();
  });

  it('gives a snippet its text, and a page or an app only its id', () => {
    const sure = (id: string): Checked => ({ picked: { id, confidence: 0.95 } });
    expect(commandToRun(sure('c-thanks'), COMMANDS)).toEqual({
      id: 'c-thanks',
      kind: 'snippet',
      text: 'よろしくお願いします。',
    });
    expect(commandToRun(sure('c-calendar'), COMMANDS)).toEqual({ id: 'c-calendar', kind: 'url' });
    expect(commandToRun(sure('c-notes'), COMMANDS)).toEqual({ id: 'c-notes', kind: 'app' });
  });

  it('runs no command that was turned off or removed since', () => {
    const sure: Checked = { picked: { id: 'c-thanks', confidence: 0.95 } };
    expect(commandToRun(sure, [SEND, { ...THANKS, on: false }])).toBeNull();
    expect(commandToRun(sure, [SEND])).toBeNull();
  });
});

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

function started(answer: Checked = { picked: null }, commands?: Command[]) {
  const harness = new FakeHarness();
  const asked: SaidTurn[] = [];
  const opened: unknown[] = [];
  current = setup(harness, {
    checkCommand: async (turn) => {
      asked.push(turn);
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
  return s.app.request(`/conversations/c1/${path}`, {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify(body),
  });
}

describe('the voice command routes', () => {
  it('checks a turn against the stored commands and answers which one to run, before Jarvis gets it', async () => {
    const { s, asked, harness } = started({ picked: { id: 'send', confidence: 0.95 } }, COMMANDS);
    const response = await post(s, 'voice-commands', { said: '送信' });
    expect(await response.json()).toEqual({ run: { id: 'send', kind: 'send', key: 'command-return' } });
    expect(asked).toEqual([{ said: '送信', language: 'ja', commands: COMMANDS }]);
    expect(harness.sent).toEqual([]);
  });

  it('answers no command when the check picks none, and refuses an empty turn', async () => {
    const { s } = started({ picked: null }, COMMANDS);
    expect(await (await post(s, 'voice-commands', { said: '明日の予定は' })).json()).toEqual({ run: null });
    expect((await post(s, 'voice-commands', { said: ' ' })).status).toBe(400);
    expect((await post(s, 'voice-commands', {})).status).toBe(400);
  });

  it('opens the page or app of a stored command that is on, by its id alone', async () => {
    const { s, opened } = started(undefined, COMMANDS);
    expect((await post(s, 'dictation/commands/c-calendar/run', {})).status).toBe(204);
    expect((await post(s, 'dictation/commands/c-notes/run', {})).status).toBe(204);
    expect(opened).toEqual([CALENDAR.action, NOTES.action]);
  });

  it('opens nothing that is not a stored page or app command that is on', async () => {
    const { s, opened } = started(undefined, [SEND, { ...CALENDAR, on: false }, THANKS]);
    expect((await post(s, 'dictation/commands/c-calendar/run', {})).status).toBe(409);
    expect((await post(s, 'dictation/commands/send/run', {})).status).toBe(409);
    expect((await post(s, 'dictation/commands/c-thanks/run', {})).status).toBe(409);
    expect((await post(s, 'dictation/commands/c-notes/run', {})).status).toBe(404);
    expect((await post(s, 'dictation/commands/..%2F..%2Fbin%2Fsh/run', {})).status).toBe(404);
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
    expect((await post(current, 'dictation/commands/c-notes/run', {})).status).toBe(502);
    expect((await post(current, 'dictation/commands/c-calendar/run', {})).status).toBe(502);
    expect(errors.mock.calls.map((call) => call.join(' '))).toEqual([
      '[jarvis] dictation command c-notes (app) did not open: OPEN_FAILED Unable to find application named Notes',
      '[jarvis] dictation command c-calendar (url) did not open: OPEN_FAILED could not open <url>',
    ]);
    errors.mockRestore();
  });
});
