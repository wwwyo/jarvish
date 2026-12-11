import { describe, expect, it, vi } from 'vitest';

import { ALLOW, ALWAYS, DENY } from '../../wrapper/answers.ts';
import type { ActionRequest } from '../../wrapper/events.ts';
import { KeptList } from '../../wrapper/kept-list.ts';
import { VISUAL_READ, VisualFetch, type VisualFetchRequest } from '../../wrapper/visual-fetch.ts';
import { en } from '../../wrapper/words/index.ts';

const TOKEN = 'cf-token-value-1234';

function setup(options: { answer?: string | Promise<string>; response?: () => Response } = {}) {
  const asked: ActionRequest[] = [];
  const sent: { url: string; init: RequestInit }[] = [];
  const visualFetch = new VisualFetch({
    hosts: (_, visualId) => (visualId === 'cf' ? ['api.cloudflare.com'] : null),
    action: async (_, request) => {
      asked.push(request);
      return options.answer ?? ALLOW;
    },
    readVariable: async (name) => (name === 'CLOUDFLARE_TOKEN' ? TOKEN : null),
    words: () => en,
    fetch: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(url), init: init ?? {} });
      return options.response?.() ?? new Response(`{"ok":true}`, { status: 200, statusText: 'OK' });
    }) as unknown as typeof fetch,
  });
  return { visualFetch, asked, sent };
}

function held(): { promise: Promise<string>; resolve: (answer: string) => void } {
  let resolve: (answer: string) => void = () => undefined;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function get(url: string, headers: Record<string, string> = {}): VisualFetchRequest {
  return { url, method: 'GET', headers };
}

describe('fetch from a visual', () => {
  it('knows nothing of a visual it was not told about', async () => {
    const { visualFetch } = setup();
    expect(await visualFetch.fetch('c1', 'other', get('https://api.cloudflare.com/x'))).toBeNull();
  });

  it('reaches only https to the hosts the visual declared, with no user or port', async () => {
    const { visualFetch, sent } = setup();
    for (const url of [
      'http://api.cloudflare.com/x',
      'https://evil.example/x',
      'https://u:p@api.cloudflare.com/x',
      'https://api.cloudflare.com:8443/x',
      'not a url',
    ]) {
      expect(await visualFetch.fetch('c1', 'cf', get(url))).toMatchObject({ ok: false });
    }
    expect(sent).toHaveLength(0);
  });

  it('asks the first time a host is read, then reads it without asking', async () => {
    const { visualFetch, asked, sent } = setup();
    expect(await visualFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a'))).toMatchObject({
      ok: true,
      status: 200,
      body: '{"ok":true}',
    });
    await visualFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/b'));
    expect(asked).toHaveLength(1);
    expect(asked[0]?.question).toContain('api.cloudflare.com');
    expect(sent).toHaveLength(2);
    await visualFetch.fetch('c2', 'cf', get('https://api.cloudflare.com/a'));
    expect(asked).toHaveLength(2);
  });

  it('asks once for reads of a host that come at the same time, and gives every one the answer', async () => {
    const answer = held();
    const { visualFetch, asked, sent } = setup({ answer: answer.promise });
    const reads = [
      visualFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a')),
      visualFetch.fetch('c1', 'cf', { url: 'https://api.cloudflare.com/b', method: 'HEAD', headers: {} }),
      visualFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/c')),
    ];
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    answer.resolve(ALLOW);
    expect(await Promise.all(reads)).toMatchObject([{ ok: true }, { ok: true }, { ok: true }]);
    expect(asked).toHaveLength(1);
    expect(sent).toHaveLength(3);
  });

  it('refuses every read waiting on a card the user refused, and asks again for the next one', async () => {
    const answer = held();
    const { visualFetch, asked, sent } = setup({ answer: answer.promise });
    const reads = [
      visualFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a')),
      visualFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/b')),
    ];
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    answer.resolve(DENY);
    expect(await Promise.all(reads)).toMatchObject([{ ok: false }, { ok: false }]);
    expect(asked).toHaveLength(1);
    expect(sent).toHaveLength(0);
    await visualFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a'));
    expect(asked).toHaveLength(2);
  });

  it('asks again for a read after the card failed', async () => {
    const asked: ActionRequest[] = [];
    let fail = true;
    const visualFetch = new VisualFetch({
      hosts: () => ['api.cloudflare.com'],
      action: async (_, request) => {
        asked.push(request);
        if (fail) throw new Error('no card');
        return ALLOW;
      },
      readVariable: async () => null,
      words: () => en,
      fetch: (async () => new Response('ok')) as unknown as typeof fetch,
    });
    await expect(visualFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a'))).rejects.toThrow('no card');
    fail = false;
    expect(await visualFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a'))).toMatchObject({ ok: true });
    expect(asked).toHaveLength(2);
  });

  it('asks separately for reads at the same time from another conversation, visual or host', async () => {
    const answer = held();
    const asked: ActionRequest[] = [];
    const visualFetch = new VisualFetch({
      hosts: () => ['api.cloudflare.com', 'api.github.com'],
      action: async (_, request) => {
        asked.push(request);
        return answer.promise;
      },
      readVariable: async () => null,
      words: () => en,
      fetch: (async () => new Response('ok')) as unknown as typeof fetch,
    });
    const reads = [
      visualFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a')),
      visualFetch.fetch('c2', 'cf', get('https://api.cloudflare.com/a')),
      visualFetch.fetch('c1', 'other', get('https://api.cloudflare.com/a')),
      visualFetch.fetch('c1', 'cf', get('https://api.github.com/a')),
    ];
    await vi.waitFor(() => expect(asked).toHaveLength(4));
    answer.resolve(ALLOW);
    await Promise.all(reads);
  });

  it('asks for every request that is not a read even when they come at the same time', async () => {
    const answer = held();
    const { visualFetch, asked, sent } = setup({ answer: answer.promise });
    const post: VisualFetchRequest = { url: 'https://api.cloudflare.com/p', method: 'POST', headers: {}, body: '{}' };
    const posts = [visualFetch.fetch('c1', 'cf', post), visualFetch.fetch('c1', 'cf', post)];
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    answer.resolve(ALLOW);
    await Promise.all(posts);
    expect(sent).toHaveLength(2);
  });

  it('asks before every request that is not a read, and sends nothing when refused', async () => {
    const post: VisualFetchRequest = { url: 'https://api.cloudflare.com/p', method: 'POST', headers: {}, body: '{}' };
    const allowed = setup();
    await allowed.visualFetch.fetch('c1', 'cf', post);
    await allowed.visualFetch.fetch('c1', 'cf', post);
    expect(allowed.asked).toHaveLength(2);
    expect(allowed.asked[0]?.detail).toContain('POST https://api.cloudflare.com/p');
    expect(allowed.sent[0]?.init.body).toBe('{}');

    const refused = setup({ answer: DENY });
    expect(await refused.visualFetch.fetch('c1', 'cf', post)).toMatchObject({ ok: false });
    expect(refused.sent).toHaveLength(0);
  });

  it('fills a variable in a header and keeps its value out of what the visual gets back', async () => {
    const { visualFetch, asked, sent } = setup({
      response: () =>
        new Response(`echo ${TOKEN}`, { headers: { 'x-echo': `Bearer ${TOKEN}`, 'set-cookie': 'session=1' } }),
    });
    const fetched = await visualFetch.fetch(
      'c1',
      'cf',
      get('https://api.cloudflare.com/a', { authorization: 'Bearer ${CLOUDFLARE_TOKEN}' }),
    );
    expect(new Headers(sent[0]?.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(asked[0]?.detail).not.toContain(TOKEN);
    expect(fetched).toMatchObject({ ok: true, body: 'echo ${CLOUDFLARE_TOKEN}' });
    if (fetched?.ok) {
      expect(fetched.headers['x-echo']).toBe('Bearer ${CLOUDFLARE_TOKEN}');
      expect(fetched.headers['set-cookie']).toBeUndefined();
    }
  });

  it('refuses a variable that is not kept or never passes to a server', async () => {
    const { visualFetch, sent } = setup();
    expect(
      await visualFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a', { authorization: '${OTHER}' })),
    ).toEqual({ ok: false, message: 'The variable OTHER is not set.' });
    expect(
      await visualFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a', { authorization: '${JARVIS_TOKEN}' })),
    ).toMatchObject({ ok: false });
    expect(sent).toHaveLength(0);
  });

  it('refuses a response that is too large', async () => {
    const { visualFetch } = setup({ response: () => new Response('x'.repeat(1_000_001)) });
    expect(await visualFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a'))).toMatchObject({ ok: false });
  });

  it('keeps a read always allowed for that visual and host, after a restart too, and still asks before sending', async () => {
    const kept = new Map<string, string>();
    const store = {
      setting: (key: string) => kept.get(key) ?? null,
      setSetting: (key: string, value: string) => void kept.set(key, value),
    };
    const titles: Record<string, string> = { 'v-0000000a': 'Cloudflare zones', 'v-0000000b': 'Cloudflare zones' };
    const started = (answer: string) => {
      const asked: ActionRequest[] = [];
      const visualFetch = new VisualFetch({
        hosts: (_, visualId) => (visualId in titles ? ['api.cloudflare.com'] : null),
        title: (_, visualId) => titles[visualId] ?? null,
        reads: new KeptList(store, 'visual-reads', VISUAL_READ, 200, 'drop-oldest'),
        action: async (_, request) => {
          asked.push(request);
          return answer;
        },
        readVariable: async () => null,
        words: () => en,
        fetch: vi.fn(async () => new Response('{}')) as unknown as typeof fetch,
      });
      return { visualFetch, asked };
    };
    const zones = get('https://api.cloudflare.com/zones');
    const send = (method: 'POST' | 'DELETE') => ({ url: 'https://api.cloudflare.com/zones', method, headers: {} });

    const first = started(ALWAYS);
    expect(await first.visualFetch.fetch('c1', 'v-0000000a', zones)).toMatchObject({ ok: true });
    expect(first.asked[0]?.options.map((option) => option.id)).toEqual([ALLOW, ALWAYS, DENY]);
    expect(first.asked[0]?.detail).toContain('Cloudflare zones');
    await first.visualFetch.fetch('c1', 'v-0000000a', send('POST'));
    expect(first.asked[1]?.options.map((option) => option.id)).toEqual([ALLOW, DENY]);

    const restarted = started(DENY);
    titles['v-0000000a'] = 'Cloudflare zones, renamed';
    expect(
      await restarted.visualFetch.fetch('c1', 'v-0000000a', get('https://api.cloudflare.com/other')),
    ).toMatchObject({ ok: true });
    expect(restarted.asked).toHaveLength(0);
    expect(await restarted.visualFetch.fetch('c1', 'v-0000000b', zones)).toMatchObject({ ok: false });
    expect(await restarted.visualFetch.fetch('c2', 'v-0000000a', zones)).toMatchObject({ ok: false });
    expect(await restarted.visualFetch.fetch('c1', 'v-0000000a', send('DELETE'))).toMatchObject({ ok: false });
    expect(restarted.asked).toHaveLength(3);
  });

  it('asks again once a read always allowed is taken back, without a restart', async () => {
    const kept = new Map<string, string>();
    const store = {
      setting: (key: string) => kept.get(key) ?? null,
      setSetting: (key: string, value: string) => void kept.set(key, value),
    };
    const reads = new KeptList(store, 'visual-reads', VISUAL_READ, 200, 'drop-oldest');
    const answers = [ALWAYS, DENY];
    const asked: ActionRequest[] = [];
    const visualFetch = new VisualFetch({
      hosts: () => ['api.cloudflare.com'],
      title: () => 'Cloudflare zones',
      reads,
      action: async (_, request) => {
        asked.push(request);
        return answers.shift() ?? DENY;
      },
      readVariable: async () => null,
      words: () => en,
      fetch: vi.fn(async () => new Response('{}')) as unknown as typeof fetch,
    });
    const zones = get('https://api.cloudflare.com/zones');
    expect(await visualFetch.fetch('c1', 'v-0000000a', zones)).toMatchObject({ ok: true });
    expect(await visualFetch.fetch('c1', 'v-0000000a', zones)).toMatchObject({ ok: true });
    expect(asked).toHaveLength(1);
    const [read] = reads.items();
    if (!read) throw new Error('not kept');
    reads.remove(read);
    expect(await visualFetch.fetch('c1', 'v-0000000a', zones)).toMatchObject({ ok: false });
    expect(asked).toHaveLength(2);
  });

  it('keeps the latest reads always allowed when the list is full', () => {
    const kept = new Map<string, string>();
    const reads = new KeptList(
      { setting: (key) => kept.get(key) ?? null, setSetting: (key, value) => void kept.set(key, value) },
      'visual-reads',
      VISUAL_READ,
      2,
      'drop-oldest',
    );
    for (const visual of ['v-00000001', 'v-00000002', 'v-00000003']) {
      expect(reads.add({ conversation: 'c1', visual, title: 'Zones', host: 'api.cloudflare.com' })).toBe('added');
    }
    expect(reads.items().map((read) => read.visual)).toEqual(['v-00000002', 'v-00000003']);
  });
});
