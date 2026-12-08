import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';

import type { Effort } from '../../src/effort.ts';
import type { LiveEvent } from '../../wrapper/events.ts';
import { Keychain } from '../../wrapper/keychain.ts';
import { API_KEY_FIELD } from '../../wrapper/setup-tools.ts';
import { Setup as OwnerSetup } from '../../wrapper/setup.ts';
import type { VoiceNow } from '../../wrapper/voice-calls.ts';
import { clientHeaders, eventsOf, FakeHarness, HOST, type Setup, setup, waitFor } from './helpers.ts';

const FAKE_KEY = ['sk', 'ant', 'test', 'y'.repeat(40)].join('-');

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

function fakeSecurity() {
  let kept = false;
  const inputs: string[] = [];
  const run = async (args: readonly string[], input?: string) => {
    if (input) inputs.push(input);
    if (args[0] === '-i') {
      kept = true;
      return 0;
    }
    if (args[0] === 'find-generic-password') return kept ? 0 : 44;
    if (args[0] === 'delete-generic-password') {
      const was = kept;
      kept = false;
      return was ? 0 : 44;
    }
    return 1;
  };
  return { run, inputs };
}

async function started(harnessName = 'claude-code', efforts?: readonly Effort[]) {
  const harness = new FakeHarness();
  if (efforts) Object.assign(harness, { efforts: () => efforts });
  harness.onSend = (context, turnId) => context.emit({ type: 'text-delta', turnId, text: 'Here.' });
  const security = fakeSecurity();
  let owner: OwnerSetup | null = null;
  current = setup(harness, {
    setup: (_dir, store) => {
      owner = new OwnerSetup(store);
      return { setup: owner, keychain: new Keychain({ available: true, run: security.run }), harness: harnessName };
    },
  });
  await current.app.request('/conversations/c1/messages', {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ text: 'hi', key: 'k1' }),
  });
  const context = harness.contexts[0];
  if (!context) throw new Error('no harness session');
  const s = current;
  const transport = new StreamableHTTPClientTransport(new URL(`http://${HOST}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${context.mcp.token}` } },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      request.headers.set('host', HOST);
      return await s.app.fetch(request);
    },
  });
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(transport);
  if (!owner) throw new Error('no setup');
  return { s, client, owner: owner as OwnerSetup, security };
}

function textOf(result: unknown): string {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  return content.map((part) => part.text ?? '').join('');
}

async function answerCard(s: Setup, nth: number, choice: string, values?: Record<string, string>) {
  const actions = await waitFor(() => {
    const found = eventsOf(s.store, 'c1').filter((event) => event.type === 'action');
    return found.length >= nth ? found : null;
  });
  const action = actions[nth - 1];
  if (action?.type !== 'action') throw new Error('no action');
  await s.app.request(`/conversations/c1/answers/${action.actionId}`, {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ choice, ...(values ? { values } : {}) }),
  });
  return action;
}

const NOW: VoiceNow = {
  engine: 'say',
  voice: 'Kyoko',
  engines: [
    { id: 'say', name: 'macOS', ready: true },
    { id: 'qwen3-tts', name: 'Qwen3-TTS', ready: false },
  ],
  voices: [{ id: 'Kyoko', name: 'Kyoko' }],
};

describe("Jarvis's own setup as tools", () => {
  it('lists every setting with its choices, and the sign-in tools only with Claude Code', async () => {
    const { client } = await started();
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'settings_read',
        'language_set',
        'voice_set',
        'sign_in_set',
        'api_key_remove',
        'permission_mode_set',
        'network_allow',
        'network_remove',
      ]),
    );
    await current?.cleanup();
    const pi = await started('pi');
    const piNames = (await pi.client.listTools()).tools.map((tool) => tool.name);
    expect(piNames).toEqual(expect.arrayContaining(['settings_read', 'language_set', 'voice_set']));
    expect(piNames).not.toContain('sign_in_set');
    expect(piNames).not.toContain('permission_mode_set');
    expect(piNames).not.toContain('network_allow');
  });

  it('asks on the card before letting commands reach a host, and takes it back without one', async () => {
    const { s, client, owner } = await started();
    const refused = client.callTool({ name: 'network_allow', arguments: { host: 'registry.npmjs.org' } });
    const card = await answerCard(s, 1, 'deny');
    expect(card.question).toContain('registry.npmjs.org');
    expect(card.detail).toContain('許可リスト');
    expect((await refused).isError).toBe(true);
    expect(owner.networkHosts()).toEqual([]);
    const allowed = client.callTool({ name: 'network_allow', arguments: { host: 'registry.npmjs.org' } });
    const always = await answerCard(s, 2, 'always');
    expect(always.options.map((option) => option.id)).toEqual(['always', 'deny']);
    const granted = await allowed;
    expect(granted.isError).toBeFalsy();
    expect(textOf(granted)).toContain('in work already running too');
    expect(owner.networkHosts()).toEqual(['registry.npmjs.org']);
    const read = await client.callTool({ name: 'settings_read', arguments: {} });
    expect(textOf(read)).toContain('Hosts commands in the sandbox may reach: registry.npmjs.org');
    const again = await client.callTool({ name: 'network_allow', arguments: { host: 'registry.npmjs.org' } });
    expect(textOf(again)).toContain('already allowed');
    const wrong = await client.callTool({ name: 'network_allow', arguments: { host: 'https://example.com' } });
    expect(wrong.isError).toBe(true);
    const removed = await client.callTool({ name: 'network_remove', arguments: { host: 'registry.npmjs.org' } });
    expect(removed.isError).toBeFalsy();
    expect(owner.networkHosts()).toEqual([]);
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'action')).toHaveLength(2);
    const missing = await client.callTool({ name: 'network_remove', arguments: { host: 'registry.npmjs.org' } });
    expect(missing.isError).toBe(true);
  });

  it('reads and picks the effort, and refuses one the model does not take', async () => {
    const { s, client } = await started('claude-code', ['low', 'high']);
    const read = async () => textOf(await client.callTool({ name: 'settings_read', arguments: {} }));
    expect(await read()).toContain('Effort: default for');
    expect(await read()).toContain('(choices: default, low, high)');

    const picked = await client.callTool({ name: 'effort_set', arguments: { effort: 'high' } });
    expect(picked.isError).toBeFalsy();
    expect(s.conversations.models('c1')).toMatchObject({ effort: 'high' });
    expect(await read()).toContain('Effort: high for');

    const refused = await client.callTool({ name: 'effort_set', arguments: { effort: 'max' } });
    expect(refused.isError).toBe(true);
    expect(s.conversations.models('c1')).toMatchObject({ effort: 'high' });

    await client.callTool({ name: 'effort_set', arguments: { effort: 'default' } });
    expect(s.conversations.models('c1')).toMatchObject({ effort: null });

    await current?.cleanup();
    const none = await started();
    const names = (await none.client.listTools()).tools.map((tool) => tool.name);
    expect(names).not.toContain('effort_set');
  });

  it('changes the language at once and tells the windows', async () => {
    const { s, client } = await started();
    const live: LiveEvent[] = [];
    const stop = s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => {
      if (event.type === 'language') live.push(event);
    });
    const changed = await client.callTool({ name: 'language_set', arguments: { language: 'en' } });
    expect(changed.isError).toBeFalsy();
    expect(s.store.language()).toBe('en');
    expect(live).toEqual([{ type: 'language', language: 'en' }]);
    stop();
  });

  it('reads and picks the voice through the panel', async () => {
    const { s, client } = await started();
    const calls: LiveEvent[] = [];
    const stop = s.conversations.follow('c1', Number.MAX_SAFE_INTEGER, (event) => {
      if (event.type !== 'voice-call') return;
      calls.push(event);
      void s.app.request(`/conversations/c1/voice-calls/${event.callId}`, {
        method: 'POST',
        headers: clientHeaders(),
        body: JSON.stringify(event.method === 'pick' ? { error: 'Qwen3-TTS is not downloaded.' } : { result: NOW }),
      });
    });
    const read = await client.callTool({ name: 'settings_read', arguments: {} });
    expect(textOf(read)).toContain('Language: ja');
    expect(textOf(read)).toContain('engine say, voice Kyoko');
    expect(textOf(read)).toContain('qwen3-tts (Qwen3-TTS, not downloaded)');
    expect(textOf(read)).toContain('Sign-in: subscription');
    expect(textOf(read)).toContain('Permission mode: auto');
    const picked = await client.callTool({ name: 'voice_set', arguments: { engine: 'qwen3-tts' } });
    expect(picked.isError).toBe(true);
    expect(textOf(picked)).toBe('Qwen3-TTS is not downloaded.');
    expect(calls.at(-1)).toMatchObject({ method: 'pick', language: 'ja', engine: 'qwen3-tts' });
    stop();
    expect(eventsOf(s.store, 'c1').some((event) => (event.type as string) === 'voice-call')).toBe(false);
  });

  it('asks on the card before changing the permission mode, with the warning for never ask', async () => {
    const { s, client, owner } = await started();
    const refused = client.callTool({ name: 'permission_mode_set', arguments: { mode: 'bypassPermissions' } });
    const card = await answerCard(s, 1, 'deny');
    expect(card.question).toContain('確認しない');
    expect(card.detail).toContain('確認なしで何でも実行します');
    expect((await refused).isError).toBe(true);
    expect(owner.permissionMode()).toBe('auto');
    const allowed = client.callTool({ name: 'permission_mode_set', arguments: { mode: 'bypassPermissions' } });
    await answerCard(s, 2, 'allow');
    expect((await allowed).isError).toBeFalsy();
    expect(owner.permissionMode()).toBe('bypassPermissions');
  });

  it('takes the API key on a hidden field of the card and keeps it only in the Keychain', async () => {
    const { s, client, owner, security } = await started();
    const bad = client.callTool({ name: 'sign_in_set', arguments: { method: 'api-key' } });
    const card = await answerCard(s, 1, 'allow', { [API_KEY_FIELD]: 'not a key' });
    expect(card.fields).toEqual([expect.objectContaining({ id: API_KEY_FIELD, type: 'secret', required: true })]);
    expect((await bad).isError).toBe(true);
    expect(owner.auth()).toBe('subscription');

    const good = client.callTool({ name: 'sign_in_set', arguments: { method: 'api-key' } });
    await answerCard(s, 2, 'allow', { [API_KEY_FIELD]: FAKE_KEY });
    const result = await good;
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).not.toContain(FAKE_KEY);
    expect(owner.auth()).toBe('api-key');
    expect(security.inputs.some((input) => input.includes(FAKE_KEY))).toBe(true);
    expect(JSON.stringify(s.store.events('c1', 0))).not.toContain(FAKE_KEY);

    const removed = client.callTool({ name: 'api_key_remove', arguments: {} });
    await answerCard(s, 3, 'allow');
    expect((await removed).isError).toBeFalsy();
    expect(owner.auth()).toBe('subscription');
    expect((await client.callTool({ name: 'api_key_remove', arguments: {} })).isError).toBe(true);
  });
});
