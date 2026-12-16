import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';

import type { FieldCall } from '../../src/field.ts';
import { DENY } from '../../wrapper/answers.ts';
import { DEFAULT_POLICY, type Policy } from '../../wrapper/control/policy.ts';
import { fieldAnswerBody, NO_FIELD_SCREEN, READ_FIRST } from '../../wrapper/field.ts';
import {
  clientHeaders,
  eventsOf,
  fakeDriver,
  FakeHarness,
  HOST,
  type Setup,
  setup,
  throughControl,
  waitFor,
} from './helpers.ts';

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

const SLACK = { app: 'Slack', pid: 41, text: 'あした行けます' };

async function started(policy: Partial<Policy> = {}) {
  const harness = new FakeHarness();
  harness.onSend = (context, turnId) => context.emit({ type: 'text-delta', turnId, text: 'Here.' });
  current = setup(harness, {
    control: {
      driver: fakeDriver(),
      openUrl: async () => ({ ok: true, data: null }),
      quitApp: async () => ({ ok: true, data: null }),
      ownPids: [],
      policy: { ...DEFAULT_POLICY, ...policy },
    },
  });
  const s = current;
  await s.app.request('/conversations/c1/messages', {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ text: 'hi', key: 'k1' }),
  });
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
  return { s, client: throughControl(connected, s.jarvisControl, context) };
}

function asPanel(s: Setup, answer: (call: FieldCall) => object) {
  const calls: FieldCall[] = [];
  const stop = s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => {
    if (event.type !== 'field-call') return;
    calls.push(event.call);
    void s.app.request(`/conversations/c1/field-calls/${event.callId}`, {
      method: 'POST',
      headers: clientHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify(answer(event.call)),
    });
  });
  return { calls, stop };
}

async function call(client: ReturnType<typeof throughControl>, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { text: string }[]).map((part) => part.text).join('');
  return { text, error: result.isError === true };
}

describe('the field the user is writing in another app', () => {
  it('asks Jarvis to read the field before it rewrites it, and asks the panel nothing', async () => {
    const { s, client } = await started();
    const panel = asPanel(s, () => ({ replaced: 'replaced' }));
    expect(await call(client, 'field_replace', { text: '明日は伺えます。' })).toEqual({
      text: READ_FIRST,
      error: true,
    });
    expect(panel.calls).toEqual([]);
    panel.stop();
  });

  it('reads the whole text and rewrites it against what was read, without a card', async () => {
    const { s, client } = await started();
    const panel = asPanel(s, (each) => (each.method === 'read' ? { read: SLACK } : { replaced: 'replaced' }));
    const read = await call(client, 'field_read');
    expect(read.error).toBe(false);
    expect(read.text).toContain(JSON.stringify({ app: 'Slack', text: 'あした行けます' }));
    expect(await call(client, 'field_replace', { text: '明日は伺えます。' })).toEqual({
      text: 'Replaced the whole text of the field in Slack.',
      error: false,
    });
    expect(await call(client, 'field_replace', { text: 'あした行けます' })).toMatchObject({ error: false });
    expect(await call(client, 'field_replace', { text: '一行目\n二行目\u001b[2J' })).toMatchObject({ error: true });
    expect(panel.calls).toEqual([
      { method: 'read' },
      { method: 'replace', pid: 41, expected: 'あした行けます', text: '明日は伺えます。' },
      { method: 'replace', pid: 41, expected: '明日は伺えます。', text: 'あした行けます' },
    ]);
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'action')).toEqual([]);
    panel.stop();
  });

  it('shows Jarvis at most 40,000 characters of a long field and says it was cut, yet rewrites against all of it', async () => {
    const { s, client } = await started();
    const long = { ...SLACK, text: 'あ'.repeat(50_000) };
    const panel = asPanel(s, (each) => (each.method === 'read' ? { read: long } : { replaced: 'replaced' }));
    const read = await call(client, 'field_read');
    expect(read.text).toContain('"cut":true');
    expect(read.text).not.toContain('あ'.repeat(40_001));
    await call(client, 'field_replace', { text: '短く' });
    expect(panel.calls.at(-1)).toEqual({ method: 'replace', pid: 41, expected: long.text, text: '短く' });
    panel.stop();
  });

  it('writes nothing over what the user typed since the read, and has Jarvis read again', async () => {
    const { s, client } = await started();
    const panel = asPanel(s, (each) => (each.method === 'read' ? { read: SLACK } : { replaced: 'changed' }));
    await call(client, 'field_read');
    const changed = await call(client, 'field_replace', { text: '明日は伺えます。' });
    expect(changed.error).toBe(true);
    expect(changed.text).toContain('field_read');
    expect(await call(client, 'field_replace', { text: '明日は伺えます。' })).toEqual({
      text: READ_FIRST,
      error: true,
    });
    panel.stop();
  });

  it('rewrites the text a later turn remembered, with no read of its own', async () => {
    const { s, client } = await started();
    const panel = asPanel(s, () => ({ replaced: 'replaced' }));
    s.fields.remember('c1', SLACK);
    expect(await call(client, 'field_replace', { text: '明日は伺えます。' })).toMatchObject({ error: false });
    expect(panel.calls).toEqual([{ method: 'replace', pid: 41, expected: 'あした行けます', text: '明日は伺えます。' }]);
    panel.stop();
  });

  it("passes on the panel's refusal and says so when no screen is connected", async () => {
    const { s, client } = await started();
    expect(await call(client, 'field_read')).toEqual({ text: NO_FIELD_SCREEN, error: true });
    const panel = asPanel(s, () => ({ error: 'No text field of another app has the keyboard focus.' }));
    expect(await call(client, 'field_read')).toEqual({
      text: 'No text field of another app has the keyboard focus.',
      error: true,
    });
    panel.stop();
  });

  it('asks on the card first when the user set rewriting to ask', async () => {
    const { s, client } = await started({ rewrite: 'ask' });
    const panel = asPanel(s, (each) => (each.method === 'read' ? { read: SLACK } : { replaced: 'replaced' }));
    await call(client, 'field_read');
    const replaced = call(client, 'field_replace', { text: '明日は伺えます。' });
    const action = await waitFor(() => eventsOf(s.store, 'c1').find((event) => event.type === 'action'));
    if (action.type !== 'action') throw new Error('no card');
    expect(action.question).toContain('Slack');
    await s.app.request(`/conversations/c1/answers/${action.actionId}`, {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ choice: DENY }),
    });
    expect(await replaced).toEqual({ text: 'The user did not allow it.', error: true });
    expect(panel.calls).toEqual([{ method: 'read' }]);
    panel.stop();
  });

  it("takes only the panel's answers of the right shape", async () => {
    expect(fieldAnswerBody.safeParse({ read: SLACK }).success).toBe(true);
    expect(fieldAnswerBody.safeParse({ replaced: 'unsupported' }).success).toBe(true);
    expect(fieldAnswerBody.safeParse({ replaced: 'maybe' }).success).toBe(false);
    expect(fieldAnswerBody.safeParse({ read: { ...SLACK, pid: 0 } }).success).toBe(false);
    const { s } = await started();
    const response = await s.app.request('/conversations/c1/field-calls/nope', {
      method: 'POST',
      headers: clientHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ replaced: 'replaced' }),
    });
    expect(response.status).toBe(404);
  });
});
