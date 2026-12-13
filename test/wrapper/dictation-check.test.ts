import { afterEach, describe, expect, it } from 'vitest';

import { DEFAULT_POLICY } from '../../wrapper/control/policy.ts';
import {
  checkAnswer,
  type Checked,
  dictationChecker,
  markedTurnPrompt,
  SAID_TO_JARVIS_ABOVE,
  SAID_TO_JARVIS_MARKER,
} from '../../wrapper/dictation-check.ts';
import { clientHeaders, eventsOf, FakeHarness, type Setup, setup, waitFor } from './helpers.ts';

function jevSaying(noul: number, status = 200) {
  const calls: RequestInit[] = [];
  const fetch = (async (_url: string, init: RequestInit) => {
    calls.push(init);
    return new Response(JSON.stringify({ answers: { said_to_jarvis: { type: 'noul', noul } } }), { status });
  }) as unknown as typeof globalThis.fetch;
  return { calls, fetch };
}

const withKey = async () => 'test-key';

describe('checking a dictated turn with Jev', () => {
  it('asks one question about the turn and the app, with the key from the Keychain variable', async () => {
    const jev = jevSaying(0.8);
    const check = dictationChecker({ readKey: withKey, fetch: jev.fetch });
    expect(await check('Slack', 'さっきの文を丁寧にして')).toEqual({ p: 0.8 });
    const body = JSON.parse(String(jev.calls[0]?.body));
    expect(body.state).toEqual({ app: 'Slack', dictated: 'さっきの文を丁寧にして' });
    expect(Object.values(body.questions).map((question) => (question as { type: string }).type)).toEqual(['noul']);
    expect(new Headers(jev.calls[0]?.headers).get('authorization')).toBe('Bearer test-key');
  });

  it('marks a turn only above the threshold', () => {
    expect(checkAnswer({ p: 0.8 })).toEqual({ marker: SAID_TO_JARVIS_MARKER, p: 0.8 });
    expect(checkAnswer({ p: SAID_TO_JARVIS_ABOVE + 0.01 }).marker).toBe(SAID_TO_JARVIS_MARKER);
    expect(checkAnswer({ p: SAID_TO_JARVIS_ABOVE })).toEqual({ marker: null });
    expect(checkAnswer({ p: 0.05 })).toEqual({ marker: null });
  });

  it('treats a failed call as an error, never as an answer, and marks nothing', async () => {
    const failing = jevSaying(0.9, 500);
    expect(await dictationChecker({ readKey: withKey, fetch: failing.fetch })('Slack', '短くして')).toBe('failed');
    const offline = dictationChecker({
      readKey: withKey,
      fetch: (async () => {
        throw new Error('offline');
      }) as unknown as typeof fetch,
    });
    expect(await offline('Slack', '短くして')).toBe('failed');
    const odd = dictationChecker({
      readKey: withKey,
      fetch: (async () => new Response('{"answers":{}}')) as unknown as typeof fetch,
    });
    expect(await odd('Slack', '短くして')).toBe('failed');
    expect(checkAnswer('failed')).toEqual({ marker: null });
  });

  it('skips the check without a key and sends nothing', async () => {
    const jev = jevSaying(0.9);
    const check = dictationChecker({ readKey: async () => null, fetch: jev.fetch });
    expect(await check('Slack', '短くして')).toBe('skipped');
    expect(jev.calls).toEqual([]);
  });
});

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

function started(answer: Checked = { p: 0.9 }) {
  const harness = new FakeHarness();
  const asked: [string, string][] = [];
  current = setup(harness, {
    checkDictated: async (app, turn) => {
      asked.push([app, turn]);
      return answer;
    },
  });
  return { s: current, harness, asked };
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
      app: 'Mail',
      field: `Hi${SAID_TO_JARVIS_MARKER}`,
      turn: 'make it polite',
      p: 0.6,
    });
    expect(prompt).toContain(JSON.stringify(`Hi${SAID_TO_JARVIS_MARKER}`));
    expect(prompt).toContain('field_replace');
  });

  it('shows only the part of a long field around the marker and leaves the change to the user', () => {
    const field = `${'a'.repeat(100_000)}turn${SAID_TO_JARVIS_MARKER}${'b'.repeat(100_000)}`;
    const prompt = markedTurnPrompt({ app: 'Notes', field, turn: 'turn', p: 0.5 });
    expect(prompt.length).toBeLessThan(41_000);
    expect(prompt).toContain(`turn${SAID_TO_JARVIS_MARKER}`);
    expect(prompt).not.toContain('field_replace');
  });

  it('finds the marker as typed, without its leading space', () => {
    const marker = SAID_TO_JARVIS_MARKER.trim();
    const field = `${'a'.repeat(100_000)}turn${marker}${'b'.repeat(100_000)}`;
    expect(markedTurnPrompt({ app: 'Notes', field, turn: 'turn', p: 0.5 })).toContain(`turn${marker}`);
  });
});

describe('the dictation routes', () => {
  it('answers a check with the marker to type, or none', async () => {
    const { s, asked } = started({ p: 0.9 });
    const response = await post(s, 'checks', { app: 'Slack', turn: '短くして' });
    expect(await response.json()).toEqual({ marker: SAID_TO_JARVIS_MARKER, p: 0.9 });
    expect(asked).toEqual([['Slack', '短くして']]);
    expect((await post(s, 'checks', { app: 'Slack', turn: '' })).status).toBe(400);
  });

  it('answers no marker for a turn at or below the threshold', async () => {
    const { s } = started({ p: 0.1 });
    expect(await (await post(s, 'checks', { app: 'Slack', turn: '明日行きます' })).json()).toEqual({ marker: null });
  });

  it('marks nothing when no key is kept', async () => {
    current = setup(new FakeHarness());
    expect(await (await post(current, 'checks', { app: 'Slack', turn: '短くして' })).json()).toEqual({
      marker: null,
    });
  });

  it('hands Jarvis the marked turn with the field, which field_replace then works on without a read', async () => {
    const { s, harness } = started();
    const field = `あした行けます。短くして${SAID_TO_JARVIS_MARKER}`;
    const response = await post(s, 'marked', { app: 'Slack', pid: 41, field, turn: '短くして', p: 0.62, key: 'k1' });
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
        checkDictated: async (_app, turn) => {
          asked.push(turn);
          return { p: 0.9 };
        },
      });
      expect(await (await post(current, 'checks', { app: 'Slack', turn: '短くして' })).json()).toEqual({
        marker: null,
      });
      const marked = await post(current, 'marked', { app: 'Slack', pid: 41, field: 'x', turn: 'y', p: 0.9, key: 'k' });
      expect(marked.status).toBe(403);
      expect(asked).toEqual([]);
      expect(harness.sent).toEqual([]);
      await current.cleanup();
      current = null;
    }
  });

  it('refuses a marked turn without its parts', async () => {
    const { s } = started();
    expect((await post(s, 'marked', { app: 'Slack', field: 'x', turn: 'y', p: 0.5, key: 'k' })).status).toBe(400);
    expect((await post(s, 'marked', { app: 'Slack', pid: 1, field: 'x', turn: 'y', p: 2, key: 'k' })).status).toBe(400);
  });
});
