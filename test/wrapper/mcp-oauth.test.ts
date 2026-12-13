import { afterEach, describe, expect, it } from 'vitest';

import type { Extensions, McpServerEntry } from '../../wrapper/extensions.ts';
import {
  type Ended,
  isSignInNeeded,
  MCP_OAUTH_SERVICE,
  McpOAuth,
  type McpOAuthOptions,
  OAuthKeychain,
} from '../../wrapper/mcp-oauth.ts';
import { en } from '../../wrapper/words/index.ts';
import { AUTH, FakeAuthorization, MCP_URL } from './fake-authorization.ts';
import { fakeKeychain } from './helpers.ts';

const ENTRY: McpServerEntry = { name: 'linear', type: 'http', url: MCP_URL };

let opened: McpOAuth[] = [];
afterEach(() => {
  for (const oauth of opened) oauth.close();
  opened = [];
});

function made(options: Partial<McpOAuthOptions> & { fake?: FakeAuthorization; entry?: McpServerEntry } = {}) {
  const fake = options.fake ?? new FakeAuthorization();
  const extensions: Extensions = { mcpServers: [options.entry ?? ENTRY], plugins: [], skills: [] };
  const store = {
    extensions: () => extensions,
    setMcpServer: (entry: McpServerEntry) => {
      extensions.mcpServers = [...extensions.mcpServers.filter((each) => each.name !== entry.name), entry];
    },
  };
  const keychain = fakeKeychain();
  const browser: string[] = [];
  const ended: Ended[] = [];
  const oauth = new McpOAuth({
    store,
    keychain: new OAuthKeychain({ available: true, run: keychain.run, read: keychain.read }),
    open: async (url) => {
      browser.push(url);
      return true;
    },
    words: () => en,
    fetch: fake.fetch,
    ended: (end) => ended.push(end),
    readVariable: async () => null,
    readKept: async () => null,
    ...options,
  });
  opened.push(oauth);
  const entry = () => extensions.mcpServers.find((each) => each.name === 'linear') as McpServerEntry;
  return { oauth, fake, store, extensions, keychain, browser, ended, entry };
}

async function signedIn(options: Parameters<typeof made>[0] = {}) {
  const made_ = made(options);
  expect(await made_.oauth.signIn(made_.entry())).toEqual({ authorizationHost: 'auth.example.test' });
  const { redirect, state, code } = made_.fake.approve(made_.browser[0] ?? '');
  const answer = await fetch(`${redirect}?code=${code}&state=${state}`);
  expect(answer.status).toBe(200);
  return made_;
}

describe('signing in to an MCP server with OAuth', () => {
  it('finds the authorization server and shows its host before anything opens', async () => {
    const { oauth, browser } = made();
    expect(await oauth.probe(ENTRY)).toBe('needed');
    expect(await oauth.discover(ENTRY)).toEqual({ authorizationHost: 'auth.example.test' });
    expect(browser).toEqual([]);
  });

  it('registers, opens the browser with PKCE, state and resource, and keeps the grant only in the Keychain', async () => {
    const { oauth, fake, browser, keychain, ended, entry } = made();
    expect(await oauth.signIn(entry())).toEqual({ authorizationHost: 'auth.example.test' });
    const url = new URL(browser[0] ?? '');
    expect(url.origin).toBe(AUTH);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('resource')).toBe(MCP_URL);
    expect(url.searchParams.get('client_id')).toBe('test-client');
    expect(url.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(keychain.kept.size).toBe(0);

    const { redirect, state, code } = fake.approve(url.href);
    const wrong = await fetch(`${redirect}?code=${code}&state=not-the-state`);
    expect(wrong.status).toBe(400);
    expect(entry().signedInAt).toBeUndefined();

    const right = await fetch(`${redirect}?code=${code}&state=${state}`);
    expect(right.status).toBe(200);
    expect(await right.text()).toContain(en.oauth.pageDone);
    expect(entry().signedInAt).toEqual(expect.any(Number));
    expect(oauth.state(entry())).toBe('signed-in');
    expect(ended).toEqual([{ server: 'linear', outcome: 'signed-in' }]);
    const grant = JSON.parse(keychain.kept.get('linear') ?? '{}') as { tokens: { access: string } };
    expect(grant.tokens.access).toBe('test-access-1');
    expect(keychain.commands.some((command) => command.join(' ').includes(MCP_OAUTH_SERVICE))).toBe(true);
    expect(JSON.stringify(entry())).not.toContain('test-access');

    await expect(fetch(`${redirect}?code=${code}&state=${state}`)).rejects.toThrow();
  });

  it('answers only GET /callback with the right Host', async () => {
    const { oauth, browser, fake, entry } = made();
    await oauth.signIn(entry());
    const { redirect, state, code } = fake.approve(browser[0] ?? '');
    const port = new URL(redirect).port;
    expect((await fetch(`http://127.0.0.1:${port}/other?state=${state}`)).status).toBe(404);
    expect((await fetch(`${redirect}?code=${code}&state=${state}`, { method: 'POST' })).status).toBe(404);
    expect((await fetch(`http://localhost:${port}/callback?code=${code}&state=${state}`)).status).toBe(404);
    expect(entry().signedInAt).toBeUndefined();
    expect(oauth.waiting('linear')).not.toBeNull();
  });

  it('stops waiting for the browser after its time', async () => {
    const { oauth, browser, fake, ended, entry } = made({ callbackMs: 50 });
    await oauth.signIn(entry());
    const { redirect, state, code } = fake.approve(browser[0] ?? '');
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(oauth.waiting('linear')).toBeNull();
    expect(ended).toEqual([{ server: 'linear', outcome: 'expired' }]);
    await expect(fetch(`${redirect}?code=${code}&state=${state}`)).rejects.toThrow();
    expect(entry().signedInAt).toBeUndefined();
  });

  it('refuses a server whose authorization server offers no registration', async () => {
    const { oauth, browser } = made({ fake: new FakeAuthorization({ registration: false }) });
    expect(await oauth.discover(ENTRY)).toEqual({ refused: 'no-registration' });
    expect(await oauth.signIn(ENTRY)).toEqual({ refused: 'no-registration' });
    expect(browser).toEqual([]);
  });

  it('refuses a sign-in page that is not https and a server with its own Authorization header', async () => {
    const { oauth } = made({ fake: new FakeAuthorization({ authorizationEndpoint: 'http://auth.example.test/a' }) });
    expect(await oauth.discover(ENTRY)).toEqual({ refused: 'not-https' });
    const own = { ...ENTRY, headers: { Authorization: 'Bearer ${LINEAR_KEY}' } };
    expect(await oauth.discover(own)).toEqual({ refused: 'own-authorization' });
    expect(await oauth.probe(own)).toBeNull();
  });

  it('refuses without a Keychain', async () => {
    const { oauth } = made({ keychain: new OAuthKeychain({ available: false }) });
    expect(await oauth.discover(ENTRY)).toEqual({ refused: 'no-keychain' });
  });
});

describe('using the sign-in', () => {
  it('refreshes near the expiry once, however many ask at the same time', async () => {
    const { oauth, fake, entry } = await signedIn({ fake: new FakeAuthorization({ expiresIn: 30 }) });
    const [a, b, c] = await Promise.all([oauth.access(entry()), oauth.access(entry()), oauth.access(entry())]);
    expect(fake.refreshes).toEqual(['test-refresh-1']);
    expect([a, b, c]).toEqual(['test-access-2', 'test-access-2', 'test-access-2']);
  });

  it('gives the headers with the variables and a fresh Authorization', async () => {
    const { oauth, entry, store } = await signedIn();
    store.setMcpServer({ ...entry(), headers: { 'X-Team': 'team-42' } });
    expect(await oauth.headers(entry(), {})).toEqual({ 'X-Team': 'team-42', Authorization: 'Bearer test-access-1' });
  });

  it("adds Authorization to the server's requests, and on a 401 refreshes once and tries again", async () => {
    const { oauth, fake, entry } = await signedIn();
    const fetchFor = oauth.fetchFor(entry());
    expect((await fetchFor(MCP_URL, { method: 'POST' })).status).toBe(200);
    fake.access = 'test-access-elsewhere';
    expect((await fetchFor(MCP_URL, { method: 'POST' })).status).toBe(200);
    expect(fake.refreshes).toEqual(['test-refresh-1']);
    const other = await fetchFor('https://other.example.test/x', {});
    expect(other.status).toBe(404);
  });

  it('goes back to needing a sign-in when the refresh is refused, and never opens the browser', async () => {
    const { oauth, fake, entry, browser, ended } = await signedIn();
    fake.access = 'test-access-elsewhere';
    fake.refresh = 'test-refresh-elsewhere';
    const error = await oauth
      .fetchFor(entry())(MCP_URL, { method: 'POST' })
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );
    expect(isSignInNeeded(error)).toBe(true);
    expect(entry().signedInAt).toBeUndefined();
    expect(oauth.state(entry())).toBe('needed');
    expect(browser).toHaveLength(1);
    expect(ended.at(-1)).toEqual({ server: 'linear', outcome: 'lost' });
  });

  it('says a sign-in is needed when the server asks for one', async () => {
    const { oauth, entry } = made();
    const error = await oauth
      .fetchFor(entry())(MCP_URL, { method: 'POST' })
      .then(
        () => null,
        (thrown: unknown) => thrown,
      );
    expect(isSignInNeeded(error)).toBe(true);
    expect(oauth.needsSignIn(entry())).toBe(true);
  });

  it('signs out by letting the grant go', async () => {
    const { oauth, entry, keychain } = await signedIn();
    expect(await oauth.signOut('linear')).toBe(true);
    expect(keychain.kept.has('linear')).toBe(false);
    expect(entry().signedInAt).toBeUndefined();
    expect(oauth.state(entry())).toBe('needed');
  });
});
