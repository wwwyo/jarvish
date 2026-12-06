import { describe, expect, it, vi } from 'vitest';

import { ALLOW, DENY } from '../../wrapper/answers.ts';
import type { ActionRequest } from '../../wrapper/events.ts';
import { VisualFetch, type VisualFetchRequest } from '../../wrapper/visual-fetch.ts';
import { en } from '../../wrapper/words/index.ts';

const TOKEN = 'cf-token-value-1234';

function setup(options: { answer?: string; response?: () => Response } = {}) {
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
});
