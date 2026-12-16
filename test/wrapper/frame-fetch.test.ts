import { describe, expect, it, vi } from 'vitest';

import { ALLOW, ALWAYS, DENY } from '../../wrapper/answers.ts';
import type { ActionRequest } from '../../wrapper/events.ts';
import { FRAME_READ, FrameFetch, type FrameFetchRequest } from '../../wrapper/frame-fetch.ts';
import { KeptList } from '../../wrapper/kept-list.ts';
import { en } from '../../wrapper/words/index.ts';

const TOKEN = 'cf-token-value-1234';

function setup(options: { answer?: string | Promise<string>; response?: () => Response } = {}) {
  const asked: ActionRequest[] = [];
  const sent: { url: string; init: RequestInit }[] = [];
  const frameFetch = new FrameFetch({
    frame: (_conversationId, frameId) =>
      frameId === 'cf' ? { title: 'Cloudflare', hosts: ['api.cloudflare.com'] } : null,
    action: async (_, request) => {
      asked.push(request);
      return options.answer ?? ALLOW;
    },
    readSecret: async (name) => (name === 'CLOUDFLARE_TOKEN' ? TOKEN : null),
    words: () => en,
    fetch: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(url), init: init ?? {} });
      return options.response?.() ?? new Response(`{"ok":true}`, { status: 200, statusText: 'OK' });
    }) as unknown as typeof fetch,
  });
  return { frameFetch, asked, sent };
}

function held(): { promise: Promise<string>; resolve: (answer: string) => void } {
  let resolve: (answer: string) => void = () => undefined;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function get(url: string, headers: Record<string, string> = {}): FrameFetchRequest {
  return { url, method: 'GET', headers };
}

describe('fetch from a frame', () => {
  it('knows nothing of a frame it was not told about', async () => {
    const { frameFetch } = setup();
    expect(await frameFetch.fetch('c1', 'other', get('https://api.cloudflare.com/x'))).toBeNull();
  });

  it('reaches only https to the hosts the frame declared, with no user or port', async () => {
    const { frameFetch, sent } = setup();
    for (const url of [
      'http://api.cloudflare.com/x',
      'https://evil.example/x',
      'https://u:p@api.cloudflare.com/x',
      'https://api.cloudflare.com:8443/x',
      'not a url',
    ]) {
      expect(await frameFetch.fetch('c1', 'cf', get(url))).toMatchObject({ ok: false });
    }
    expect(sent).toHaveLength(0);
  });

  it('asks the first time a host is read, then reads it without asking, from any conversation', async () => {
    const { frameFetch, asked, sent } = setup();
    expect(await frameFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a'))).toMatchObject({
      ok: true,
      status: 200,
      body: '{"ok":true}',
    });
    await frameFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/b'));
    expect(asked).toHaveLength(1);
    expect(asked[0]?.question).toContain('api.cloudflare.com');
    expect(sent).toHaveLength(2);
    await frameFetch.fetch('c2', 'cf', get('https://api.cloudflare.com/a'));
    expect(asked).toHaveLength(1);
  });

  it('asks once for reads of a host that come at the same time, and gives every one the answer', async () => {
    const answer = held();
    const { frameFetch, asked, sent } = setup({ answer: answer.promise });
    const reads = [
      frameFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a')),
      frameFetch.fetch('c1', 'cf', { url: 'https://api.cloudflare.com/b', method: 'HEAD', headers: {} }),
      frameFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/c')),
    ];
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    answer.resolve(ALLOW);
    expect(await Promise.all(reads)).toMatchObject([{ ok: true }, { ok: true }, { ok: true }]);
    expect(asked).toHaveLength(1);
    expect(sent).toHaveLength(3);
  });

  it('refuses every read waiting on a card the user refused, and asks again for the next one', async () => {
    const answer = held();
    const { frameFetch, asked, sent } = setup({ answer: answer.promise });
    const reads = [
      frameFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a')),
      frameFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/b')),
    ];
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    answer.resolve(DENY);
    expect(await Promise.all(reads)).toMatchObject([{ ok: false }, { ok: false }]);
    expect(asked).toHaveLength(1);
    expect(sent).toHaveLength(0);
    await frameFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a'));
    expect(asked).toHaveLength(2);
  });

  it('asks again for a read after the card failed', async () => {
    const asked: ActionRequest[] = [];
    let fail = true;
    const frameFetch = new FrameFetch({
      frame: () => ({ title: 'Cloudflare', hosts: ['api.cloudflare.com'] }),
      action: async (_, request) => {
        asked.push(request);
        if (fail) throw new Error('no card');
        return ALLOW;
      },
      readSecret: async () => null,
      words: () => en,
      fetch: (async () => new Response('ok')) as unknown as typeof fetch,
    });
    await expect(frameFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a'))).rejects.toThrow('no card');
    fail = false;
    expect(await frameFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a'))).toMatchObject({ ok: true });
    expect(asked).toHaveLength(2);
  });

  it('asks separately for reads at the same time from another frame or host', async () => {
    const answer = held();
    const asked: ActionRequest[] = [];
    const frameFetch = new FrameFetch({
      frame: () => ({ title: 'Cloudflare', hosts: ['api.cloudflare.com', 'api.github.com'] }),
      action: async (_, request) => {
        asked.push(request);
        return answer.promise;
      },
      readSecret: async () => null,
      words: () => en,
      fetch: (async () => new Response('ok')) as unknown as typeof fetch,
    });
    const reads = [
      frameFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a')),
      frameFetch.fetch('c2', 'cf', get('https://api.cloudflare.com/a')),
      frameFetch.fetch('c1', 'other', get('https://api.cloudflare.com/a')),
      frameFetch.fetch('c1', 'cf', get('https://api.github.com/a')),
    ];
    await vi.waitFor(() => expect(asked).toHaveLength(3));
    answer.resolve(ALLOW);
    await Promise.all(reads);
  });

  it('asks for every request that is not a read even when they come at the same time', async () => {
    const answer = held();
    const { frameFetch, asked, sent } = setup({ answer: answer.promise });
    const post: FrameFetchRequest = { url: 'https://api.cloudflare.com/p', method: 'POST', headers: {}, body: '{}' };
    const posts = [frameFetch.fetch('c1', 'cf', post), frameFetch.fetch('c1', 'cf', post)];
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    answer.resolve(ALLOW);
    await Promise.all(posts);
    expect(sent).toHaveLength(2);
  });

  it('asks before every request that is not a read, and sends nothing when refused', async () => {
    const post: FrameFetchRequest = { url: 'https://api.cloudflare.com/p', method: 'POST', headers: {}, body: '{}' };
    const allowed = setup();
    await allowed.frameFetch.fetch('c1', 'cf', post);
    await allowed.frameFetch.fetch('c1', 'cf', post);
    expect(allowed.asked).toHaveLength(2);
    expect(allowed.asked[0]?.detail).toContain('POST https://api.cloudflare.com/p');
    expect(allowed.sent[0]?.init.body).toBe('{}');

    const refused = setup({ answer: DENY });
    expect(await refused.frameFetch.fetch('c1', 'cf', post)).toMatchObject({ ok: false });
    expect(refused.sent).toHaveLength(0);
  });

  it('fills a secret in a header and keeps its value out of what the frame gets back', async () => {
    const { frameFetch, asked, sent } = setup({
      response: () =>
        new Response(`echo ${TOKEN}`, { headers: { 'x-echo': `Bearer ${TOKEN}`, 'set-cookie': 'session=1' } }),
    });
    const fetched = await frameFetch.fetch(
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

  it('refuses a secret that is not kept or never passes to a server', async () => {
    const { frameFetch, sent } = setup();
    expect(
      await frameFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a', { authorization: '${OTHER}' })),
    ).toEqual({ ok: false, message: 'The secret OTHER is not set.' });
    expect(
      await frameFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a', { authorization: '${JARVIS_TOKEN}' })),
    ).toMatchObject({ ok: false });
    expect(sent).toHaveLength(0);
  });

  it('refuses a response that is too large', async () => {
    const { frameFetch } = setup({ response: () => new Response('x'.repeat(1_000_001)) });
    expect(await frameFetch.fetch('c1', 'cf', get('https://api.cloudflare.com/a'))).toMatchObject({ ok: false });
  });

  it('keeps a read always allowed for that frame and host, from any conversation and after a restart, and still asks before sending', async () => {
    const kept = new Map<string, string>();
    const store = {
      setting: (key: string) => kept.get(key) ?? null,
      setSetting: (key: string, value: string) => void kept.set(key, value),
    };
    const titles: Record<string, string> = { 'f-0000000a': 'Cloudflare zones', 'f-0000000b': 'Cloudflare zones' };
    const started = (answer: string) => {
      const asked: ActionRequest[] = [];
      const frameFetch = new FrameFetch({
        frame: (_conversationId, frameId) => {
          const title = titles[frameId];
          return title === undefined ? null : { title, hosts: ['api.cloudflare.com'] };
        },
        reads: new KeptList(store, 'frame-reads', FRAME_READ, 200, 'drop-oldest'),
        action: async (_, request) => {
          asked.push(request);
          return answer;
        },
        readSecret: async () => null,
        words: () => en,
        fetch: vi.fn(async () => new Response('{}')) as unknown as typeof fetch,
      });
      return { frameFetch, asked };
    };
    const zones = get('https://api.cloudflare.com/zones');
    const send = (method: 'POST' | 'DELETE') => ({ url: 'https://api.cloudflare.com/zones', method, headers: {} });

    const first = started(ALWAYS);
    expect(await first.frameFetch.fetch('c1', 'f-0000000a', zones)).toMatchObject({ ok: true });
    expect(first.asked[0]?.options.map((option) => option.id)).toEqual([ALLOW, ALWAYS, DENY]);
    expect(first.asked[0]?.detail).toContain('Cloudflare zones');
    await first.frameFetch.fetch('c1', 'f-0000000a', send('POST'));
    expect(first.asked[1]?.options.map((option) => option.id)).toEqual([ALLOW, DENY]);

    const restarted = started(DENY);
    titles['f-0000000a'] = 'Cloudflare zones, renamed';
    expect(await restarted.frameFetch.fetch('c1', 'f-0000000a', get('https://api.cloudflare.com/other'))).toMatchObject(
      { ok: true },
    );
    expect(restarted.asked).toHaveLength(0);
    expect(await restarted.frameFetch.fetch('c1', 'f-0000000b', zones)).toMatchObject({ ok: false });
    expect(await restarted.frameFetch.fetch('c2', 'f-0000000a', zones)).toMatchObject({ ok: true });
    expect(await restarted.frameFetch.fetch('c1', 'f-0000000a', send('DELETE'))).toMatchObject({ ok: false });
    expect(restarted.asked).toHaveLength(2);
  });

  it('asks again once a read always allowed is taken back, without a restart', async () => {
    const kept = new Map<string, string>();
    const store = {
      setting: (key: string) => kept.get(key) ?? null,
      setSetting: (key: string, value: string) => void kept.set(key, value),
    };
    const reads = new KeptList(store, 'frame-reads', FRAME_READ, 200, 'drop-oldest');
    const answers = [ALWAYS, DENY];
    const asked: ActionRequest[] = [];
    const frameFetch = new FrameFetch({
      frame: () => ({ title: 'Cloudflare zones', hosts: ['api.cloudflare.com'] }),
      reads,
      action: async (_, request) => {
        asked.push(request);
        return answers.shift() ?? DENY;
      },
      readSecret: async () => null,
      words: () => en,
      fetch: vi.fn(async () => new Response('{}')) as unknown as typeof fetch,
    });
    const zones = get('https://api.cloudflare.com/zones');
    expect(await frameFetch.fetch('c1', 'f-0000000a', zones)).toMatchObject({ ok: true });
    expect(await frameFetch.fetch('c1', 'f-0000000a', zones)).toMatchObject({ ok: true });
    expect(asked).toHaveLength(1);
    const [read] = reads.items();
    if (!read) throw new Error('not kept');
    reads.remove(read);
    expect(await frameFetch.fetch('c1', 'f-0000000a', zones)).toMatchObject({ ok: false });
    expect(asked).toHaveLength(2);
  });

  it('keeps the latest reads always allowed when the list is full', () => {
    const kept = new Map<string, string>();
    const reads = new KeptList(
      { setting: (key) => kept.get(key) ?? null, setSetting: (key, value) => void kept.set(key, value) },
      'frame-reads',
      FRAME_READ,
      2,
      'drop-oldest',
    );
    for (const frame of ['f-00000001', 'f-00000002', 'f-00000003']) {
      expect(reads.add({ frame, title: 'Zones', host: 'api.cloudflare.com' })).toBe('added');
    }
    expect(reads.items().map((read) => read.frame)).toEqual(['f-00000002', 'f-00000003']);
  });
});
