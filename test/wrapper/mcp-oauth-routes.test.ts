import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';

import type { McpServerEntry } from '../../wrapper/extensions.ts';
import { transportFor } from '../../wrapper/mcp-client.ts';
import { inspectServer } from '../../wrapper/mcp-inspect.ts';
import { McpOAuth, OAuthKeychain } from '../../wrapper/mcp-oauth.ts';
import { ja } from '../../wrapper/words/index.ts';
import { FakeAuthorization, MCP_URL } from './fake-authorization.ts';
import { clientHeaders, FakeHarness, fakeKeychain, HOST, type Setup, setup, waitFor } from './helpers.ts';

const LINEAR: McpServerEntry = { name: 'linear', type: 'http', url: MCP_URL };

let current: Setup | null = null;
let oauth: McpOAuth | null = null;
afterEach(async () => {
  oauth?.close();
  oauth = null;
  await current?.cleanup();
  current = null;
});

async function started(servers: McpServerEntry[] = [LINEAR]) {
  const fake = new FakeAuthorization();
  const browser: string[] = [];
  const keychain = fakeKeychain();
  const harness = new FakeHarness();
  harness.onSend = () => {};
  current = setup(harness, {
    oauth: (store) => {
      oauth = new McpOAuth({
        store,
        keychain: new OAuthKeychain({ available: true, run: keychain.run, read: keychain.read }),
        fetch: fake.fetch,
        open: async (url) => {
          browser.push(url);
          return true;
        },
        words: () => ja,
        readVariable: async () => null,
        readKept: async () => null,
      });
      return oauth;
    },
    inspect: (entry) =>
      inspectServer(entry, {
        transport: (each, env) => transportFor(each, env, { fetch: (oauth as McpOAuth).fetchFor(each) }),
      }),
  });
  for (const server of servers) current.store.setMcpServer(server);
  await current.app.request('/conversations/c1/messages', {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ text: 'hi', key: 'k1' }),
  });
  const context = harness.contexts[0];
  if (!context) throw new Error('no harness session');
  return { s: current, fake, browser, keychain, mcpToken: context.mcp.token };
}

async function connect(s: Setup, token: string) {
  const transport = new StreamableHTTPClientTransport(new URL(`http://${HOST}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: async (input, init) => {
      const request = new Request(input, init);
      request.headers.set('host', HOST);
      return await s.app.fetch(request);
    },
  });
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(transport);
  return client;
}

async function finish(fake: FakeAuthorization, browser: string[]) {
  const url = await waitFor(() => browser[0]);
  const { redirect, state, code } = fake.approve(url);
  return fetch(`${redirect}?code=${code}&state=${state}`);
}

function textOf(result: unknown): string {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  return content.map((part) => part.text ?? '').join('');
}

async function answer(s: Setup, choice: string) {
  const action = await waitFor(() => s.store.events('c1', 0).find((event) => event.type === 'action'));
  if (action.type !== 'action') throw new Error('no action');
  await s.app.request(`/conversations/c1/answers/${action.actionId}`, {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ choice }),
  });
  return action;
}

async function settings(s: Setup) {
  const response = await s.app.request('/extensions', { headers: clientHeaders() });
  return ((await response.json()) as { mcpServers: (McpServerEntry & { signIn?: string })[] }).mcpServers;
}

describe('signing in from the settings window', () => {
  it('shows a server that asks for a sign-in, opens the browser at once, and shows it signed in after', async () => {
    const { s, fake, browser } = await started();
    const inside = await s.app.request('/extensions/mcp-servers/linear/inside', { headers: clientHeaders() });
    expect(await inside.json()).toEqual({ signIn: 'needed' });
    expect((await settings(s))[0]?.signIn).toBe('needed');

    const signIn = await s.app.request('/extensions/mcp-servers/linear/sign-in', {
      method: 'POST',
      headers: clientHeaders(),
    });
    expect(signIn.status).toBe(202);
    expect(await signIn.json()).toEqual({ authorizationHost: 'auth.example.test' });
    expect(browser).toHaveLength(1);
    const page = await finish(fake, browser);
    expect(await page.text()).toContain(ja.oauth.pageDone);

    const [row] = await settings(s);
    expect(row?.signIn).toBe('signed-in');
    expect(typeof row?.signedInAt).toBe('number');
    expect(JSON.stringify(row)).not.toContain('test-access');

    const out = await s.app.request('/extensions/mcp-servers/linear/sign-in', {
      method: 'DELETE',
      headers: clientHeaders(),
    });
    expect(out.status).toBe(200);
    const [after] = await settings(s);
    expect(after?.signedInAt).toBeUndefined();
    expect(after?.signIn).toBe('needed');
  });

  it('lets the sign-in go when the server is removed or moved to another place', async () => {
    const { s, fake, browser, keychain } = await started();
    await s.app.request('/extensions/mcp-servers/linear/sign-in', { method: 'POST', headers: clientHeaders() });
    await finish(fake, browser);
    expect(keychain.kept.has('linear')).toBe(true);

    const same = await s.app.request('/extensions/mcp-servers/linear', {
      method: 'PUT',
      headers: clientHeaders(),
      body: JSON.stringify({ ...LINEAR, headers: { 'X-Team': 'one' } }),
    });
    expect(same.status).toBe(200);
    expect(s.store.extensions().mcpServers[0]?.signedInAt).toBeTypeOf('number');

    const moved = await s.app.request('/extensions/mcp-servers/linear', {
      method: 'PUT',
      headers: clientHeaders(),
      body: JSON.stringify({ ...LINEAR, url: 'https://other.example.test/mcp' }),
    });
    expect(moved.status).toBe(200);
    expect(s.store.extensions().mcpServers[0]?.signedInAt).toBeUndefined();
    expect(keychain.kept.has('linear')).toBe(false);
  });

  it('refuses a server that sends its own Authorization header', async () => {
    const { s, browser } = await started([{ ...LINEAR, headers: { Authorization: 'Bearer ${LINEAR_KEY}' } }]);
    const signIn = await s.app.request('/extensions/mcp-servers/linear/sign-in', {
      method: 'POST',
      headers: clientHeaders(),
    });
    expect(signIn.status).toBe(409);
    expect(await signIn.json()).toEqual({ error: ja.oauth.refused['own-authorization'] });
    expect(browser).toEqual([]);
  });
});

describe("Claude Code's headers for a signed-in server", () => {
  it("answers only a conversation's MCP token, with a fresh Authorization", async () => {
    const { s, fake, browser, mcpToken } = await started();
    await s.app.request('/extensions/mcp-servers/linear/sign-in', { method: 'POST', headers: clientHeaders() });
    await finish(fake, browser);
    const ask = (token?: string) =>
      s.app.request('/mcp-oauth/linear/headers', {
        headers: { host: HOST, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      });
    expect((await ask()).status).toBe(401);
    expect((await ask('client-token-for-tests')).status).toBe(401);
    expect((await ask('not-a-token')).status).toBe(401);
    const answered = await ask(mcpToken);
    expect(answered.status).toBe(200);
    expect(await answered.json()).toEqual({ Authorization: `Bearer ${fake.access}` });
    const unknown = await s.app.request('/mcp-oauth/nobody/headers', {
      headers: { host: HOST, authorization: `Bearer ${mcpToken}` },
    });
    expect(unknown.status).toBe(404);
  });

  it('says the sign-in is needed for a server not signed in to', async () => {
    const { s, mcpToken } = await started();
    const answered = await s.app.request('/mcp-oauth/linear/headers', {
      headers: { host: HOST, authorization: `Bearer ${mcpToken}` },
    });
    expect(answered.status).toBe(409);
  });
});

describe('signing in from the conversation', () => {
  it('asks on a card that names the sign-in host, then opens the browser', async () => {
    const { s, fake, browser, mcpToken } = await started();
    const client = await connect(s, mcpToken);
    expect(textOf(await client.callTool({ name: 'extensions_list', arguments: {} }))).toContain('sign-in needed');
    const called = client.callTool({ name: 'mcp_server_sign_in', arguments: { name: 'linear' } });
    const action = await answer(s, 'allow');
    expect(action.question).toContain(ja.step.signInServer('linear', 'auth.example.test'));
    expect(action.detail).toContain('auth.example.test');
    expect(textOf(await called)).toContain('Opened the browser');
    expect(browser).toHaveLength(1);
    await finish(fake, browser);
    const notice = await waitFor(() =>
      s.store.events('c1', 0).find((event) => event.type === 'notice' && event.kind === 'signed-in'),
    );
    expect(notice).toBeDefined();
    expect(textOf(await client.callTool({ name: 'extensions_list', arguments: {} }))).toContain('signed in');

    expect(textOf(await client.callTool({ name: 'mcp_server_sign_out', arguments: { name: 'linear' } }))).toContain(
      'linear',
    );
    expect(s.store.extensions().mcpServers[0]?.signedInAt).toBeUndefined();
    await client.close();
  });

  it('adds a server that asks for a sign-in with the host on its card, and opens the browser once allowed', async () => {
    const { s, browser, mcpToken } = await started([]);
    const client = await connect(s, mcpToken);
    const called = client.callTool({ name: 'mcp_server_set', arguments: { ...LINEAR } });
    const action = await answer(s, 'allow');
    expect(browser).toEqual([]);
    expect(action.detail).toContain(ja.extensions.signInAt('auth.example.test'));
    expect(textOf(await called)).toContain('Opened the browser to sign in at auth.example.test');
    expect(browser).toHaveLength(1);
    await client.close();
  });
});
