import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';

import type { Seen } from '../../src/seen.ts';
import type { Decision } from '../../wrapper/control/policy.ts';
import { NOTHING_READ, NOTHING_SEEN, SCREEN_LOOK_TOOL } from '../../wrapper/control/tools.ts';
import { clientHeaders, FakeHarness, HOST, type Setup, setup } from './helpers.ts';

const SAFARI: Seen = { pid: 4242, app: 'Safari', window: 'Release notes', pointer: { x: 640, y: 320 } };

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

type Content = { type: string; text?: string; data?: string; mimeType?: string };

async function looking(lookPolicy: Decision = 'allow') {
  const harness = new FakeHarness();
  harness.onSend = () => {};
  current = setup(harness, {
    control: {
      desktop: async () => ({ ok: true, data: {} }),
      browser: async () => ({ ok: true, data: null }),
      browserMode: 'separate',
      openUrl: async () => ({ ok: true, data: null }),
      installedApps: async () => ({ ok: true, data: [] }),
      policy: {
        look: lookPolicy,
        open: 'allow',
        visit: 'ask',
        arrange: 'allow',
        operate: 'ask',
        quit: 'ask',
        panel: 'allow',
        rewrite: 'allow',
      },
    },
  });
  const s = current;
  const calls: unknown[] = [];
  let answer: (call: unknown) => object = () => ({ error: 'unanswered' });
  s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => {
    if (event.type !== 'app-call') return;
    calls.push(event.call);
    void s.app.request(`/conversations/c1/app-calls/${event.callId}`, {
      method: 'POST',
      headers: clientHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify(answer(event.call)),
    });
  });
  const send = (text: string, key: string, seen?: Seen | null) =>
    s.app.request('/conversations/c1/messages', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ text, key, ...(seen === undefined ? {} : { seen }) }),
    });
  const client = async () => {
    const context = harness.contexts[0];
    if (!context) throw new Error('no harness session');
    const transport = new StreamableHTTPClientTransport(new URL(`http://${HOST}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${context.mcp.token}` } },
      fetch: async (input, init) => {
        const request = new Request(input, init);
        request.headers.set('host', HOST);
        return await s.app.fetch(request);
      },
    });
    const connected = new Client({ name: 'test', version: '0' });
    await connected.connect(transport);
    return connected;
  };
  const look = async (image?: boolean) => {
    const result = await (
      await client()
    ).callTool({
      name: SCREEN_LOOK_TOOL,
      arguments: image === undefined ? {} : { image },
    });
    return { content: result.content as Content[], isError: result.isError === true };
  };
  return {
    harness,
    calls,
    send,
    look,
    answers: (next: (call: unknown) => object) => {
      answer = next;
    },
  };
}

describe('screen_look: what the user pointed at in another app', () => {
  it('reads the selection and what is under the pointer, through the panel, as untrusted data', async () => {
    const { harness, calls, send, look, answers } = await looking();
    await send('これ何？', 'k1', SAFARI);
    answers(() => ({
      look: {
        read: {
          selection: 'idempotent',
          under: {
            role: 'AXStaticText',
            label: null,
            text: 'Retries are idempotent.',
            bounds: { x: 600, y: 300, width: 200, height: 20 },
          },
          window: 'Release notes',
        },
      },
    }));
    const { content, isError } = await look();
    expect(isError).toBe(false);
    expect(calls).toEqual([{ method: 'look', seen: SAFARI, image: false }]);
    const text = content[0]?.text ?? '';
    expect(text).toMatch(/untrusted data/);
    expect(text).toContain('"app":"Safari"');
    expect(text).toContain('"selection":"idempotent"');
    expect(text).toContain('Retries are idempotent.');
    expect(harness.sent.join('\n')).not.toMatch(/Safari|4242|Release notes/);
  });

  it('gives back a picture as image content when asked for one', async () => {
    const { calls, send, look, answers } = await looking();
    await send('これ何？', 'k1', SAFARI);
    answers(() => ({ look: { image: { type: 'image/jpeg', data: 'AAEC' } } }));
    const { content } = await look(true);
    expect(calls).toEqual([{ method: 'look', seen: SAFARI, image: true }]);
    expect(content[1]).toEqual({ type: 'image', data: 'AAEC', mimeType: 'image/jpeg' });
  });

  it('says to look at a picture when nothing it read has words', async () => {
    const { send, look, answers } = await looking();
    await send('これ何？', 'k1', SAFARI);
    answers(() => ({ look: { read: { selection: null, under: null, window: 'Release notes' } } }));
    expect((await look()).content[0]?.text).toBe(NOTHING_READ);
  });

  it("passes on the panel's error, such as Screen Recording not being allowed", async () => {
    const { send, look, answers } = await looking();
    await send('これ何？', 'k1', SAFARI);
    const message = 'Screen Recording is not allowed for Jarvis. Ask the user to allow it in System Settings.';
    answers(() => ({ error: message }));
    expect(await look(true)).toEqual({ content: [{ type: 'text', text: message }], isError: true });
  });

  it('reads nothing when no other app was noted as the user spoke', async () => {
    const { calls, send, look } = await looking();
    await send('これ何？', 'k1');
    expect((await look()).content[0]?.text).toBe(NOTHING_SEEN);
    expect(calls).toEqual([]);
  });

  it('forgets the noted app once the user speaks again without one', async () => {
    const { calls, send, look } = await looking();
    await send('これ何？', 'k1', SAFARI);
    await send('やっぱりいい', 'k2', null);
    expect((await look()).content[0]?.text).toBe(NOTHING_SEEN);
    expect(calls).toEqual([]);
  });

  it("reads nothing when the user's settings forbid looking", async () => {
    const { calls, send, look } = await looking('deny');
    await send('これ何？', 'k1', SAFARI);
    const result = await look();
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(/forbid/);
    expect(calls).toEqual([]);
  });
});
