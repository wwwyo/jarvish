import { afterEach, describe, expect, it } from 'vitest';

import type { Extensions, McpServerEntry } from '../../wrapper/extensions.ts';
import {
  type Ended,
  isSignInNeeded,
  MCP_OAUTH_SERVICE,
  McpOAuth,
  type McpOAuthOptions,
  OAuthKeychain,
  RefreshFailed,
} from '../../wrapper/mcp-oauth.ts';
import { en } from '../../wrapper/words/index.ts';
import { AUTH, FakeAuthorization, MCP_URL } from './fake-authorization.ts';
import { fakeKeychain, waitFor } from './helpers.ts';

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
  const reads: string[][] = [];
  const browser: string[] = [];
  const ended: Ended[] = [];
  const oauth = new McpOAuth({
    store,
    keychain: new OAuthKeychain({
      available: true,
      run: keychain.run,
      read: async (args) => {
        reads.push([...args]);
        return keychain.read(args);
      },
    }),
    open: async (url) => {
      browser.push(url);
      return true;
    },
    words: () => en,
    fetch: fake.fetch,
    ended: (end) => ended.push(end),
    readSecret: async () => null,
    readKept: async () => null,
    ...options,
  });
  opened.push(oauth);
  const entry = () => extensions.mcpServers.find((each) => each.name === 'linear') as McpServerEntry;
  return { oauth, fake, store, extensions, keychain, reads, browser, ended, entry };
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
    const { oauth, fake, browser, keychain, reads, ended, entry } = made();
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
    expect(reads.some((command) => command.join(' ').includes(MCP_OAUTH_SERVICE))).toBe(true);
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

  it('gives the headers with the placeholders filled and a fresh Authorization', async () => {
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

async function thrown(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (error: unknown) => error,
  );
}

describe('keeping the sign-in right when things change underneath it', () => {
  it('counts a Keychain save only when the item now holds the new grant', async () => {
    const keychain = fakeKeychain({ failSave: true });
    keychain.kept.set('linear', '{"old":true}');
    const oauthKeychain = new OAuthKeychain({ available: true, run: keychain.run, read: keychain.read });
    const grant = {
      origin: 'https://mcp.example.test',
      issuer: AUTH,
      redirectPort: 4000,
      client: { clientId: 'test-client' },
      discovery: { authorizationServerUrl: AUTH },
    };
    expect(await oauthKeychain.save('linear', grant)).toBe(false);
    const working = fakeKeychain();
    working.kept.set('linear', '{"old":true}');
    expect(
      await new OAuthKeychain({ available: true, run: working.run, read: working.read }).save('linear', grant),
    ).toBe(true);
  });

  it('asks the server with its own headers and placeholders filled in, as its connection does', async () => {
    const fake = new FakeAuthorization({ askedOnlyWith: { header: 'X-Team', value: 'fake-team' } });
    const entry = { ...ENTRY, headers: { 'X-Team': '${TEAM_KEY}' } };
    const without = made({ fake, entry });
    expect(await without.oauth.probe(entry)).toBeNull();
    const filled = made({
      fake,
      entry,
      readSecret: async (name) => (name === 'TEAM_KEY' ? 'fake-team' : null),
    });
    expect(await filled.oauth.probe(entry)).toBe('needed');
    expect(await filled.oauth.discover(entry)).toEqual({ authorizationHost: 'auth.example.test' });
  });

  it('lets a sign-out stop a sign-in whose code is still being exchanged', async () => {
    let release = () => {};
    const fake = new FakeAuthorization({ tokenHeld: new Promise<void>((resolve) => (release = resolve)) });
    const { oauth, browser, keychain, ended, entry } = made({ fake });
    await oauth.signIn(entry());
    const { redirect, state, code } = fake.approve(browser[0] ?? '');
    const page = fetch(`${redirect}?code=${code}&state=${state}`);
    await waitFor(() => fake.calls.find((call) => call === `POST ${AUTH}/token`));
    expect(await oauth.signOut('linear')).toBe(true);
    release();
    expect((await page).status).toBe(400);
    expect(entry().signedInAt).toBeUndefined();
    expect(keychain.kept.has('linear')).toBe(false);
    expect(ended).toEqual([{ server: 'linear', outcome: 'signed-out' }]);
  });

  it('stops an exchange that runs past the time to wait, and closes its listener', async () => {
    const fake = new FakeAuthorization({ tokenHeld: new Promise<void>(() => {}) });
    const { oauth, browser, ended, entry } = made({ fake, callbackMs: 300 });
    await oauth.signIn(entry());
    const { redirect, state, code } = fake.approve(browser[0] ?? '');
    const page = await fetch(`${redirect}?code=${code}&state=${state}`);
    expect(page.status).toBe(400);
    expect(ended).toEqual([{ server: 'linear', outcome: 'expired' }]);
    expect(oauth.waiting('linear')).toBeNull();
    await expect(fetch(`${redirect}?code=${code}&state=${state}`)).rejects.toThrow();
    expect(entry().signedInAt).toBeUndefined();
  });

  it('uses a token with no refresh token until it really expires', async () => {
    let now = 1_000_000;
    const { oauth, entry, ended } = await signedIn({
      fake: new FakeAuthorization({ expiresIn: 30, noRefreshToken: true }),
      now: () => now,
    });
    expect(await oauth.access(entry())).toBe('test-access-1');
    expect(entry().signedInAt).toBeTypeOf('number');
    now += 31_000;
    expect(await oauth.access(entry())).toBeNull();
    expect(ended.at(-1)).toEqual({ server: 'linear', outcome: 'lost' });
  });

  it('leaves a server that never asked for a sign-in as it was when signed out of', async () => {
    const { oauth, entry } = made();
    expect(await oauth.signOut('linear')).toBe(true);
    expect(oauth.state(entry())).toBeNull();
  });

  it('says so when the Keychain does not let a forgotten sign-in go', async () => {
    const keychain = fakeKeychain();
    const stuck = new OAuthKeychain({
      available: true,
      run: async (args, input) => (args[0] === 'delete-generic-password' ? 1 : keychain.run(args, input)),
      read: keychain.read,
    });
    keychain.kept.set('linear', '{}');
    const { oauth } = made({ keychain: stuck });
    expect(await oauth.forget('linear')).toBe(false);
  });

  it('keeps the sign-in when a refresh fails for a while, and says it is not a sign-in that is needed', async () => {
    const fake = new FakeAuthorization({ expiresIn: 30 });
    const { oauth, entry, keychain } = await signedIn({ fake });
    fake.options.refreshDown = true;
    const error = await thrown(oauth.access(entry()));
    expect(error).toBeInstanceOf(RefreshFailed);
    expect(isSignInNeeded(error)).toBe(false);
    expect(entry().signedInAt).toBeTypeOf('number');
    expect(JSON.parse(keychain.kept.get('linear') ?? '{}').tokens.access).toBe('test-access-1');
    fake.options.refreshDown = false;
    expect(await oauth.access(entry())).toBe('test-access-2');
  });

  it('never writes back a refresh that ends after a sign-out', async () => {
    const { oauth, entry, keychain } = await signedIn({ fake: new FakeAuthorization({ expiresIn: 30 }) });
    const refreshing = oauth.access(entry());
    expect(await oauth.signOut('linear')).toBe(true);
    expect(await refreshing).toBeNull();
    expect(keychain.kept.has('linear')).toBe(false);
    expect(entry().signedInAt).toBeUndefined();
  });

  it('keeps a refreshed grant when an older Keychain read comes back after the refresh', async () => {
    let now = 1_000_000;
    let gate: Promise<void> | undefined;
    const keychain = fakeKeychain();
    const slow = new OAuthKeychain({
      available: true,
      run: keychain.run,
      read: async (args) => {
        const wait = gate;
        gate = undefined;
        const printed = await keychain.read(args);
        if (wait) await wait;
        return printed;
      },
    });
    const fake = new FakeAuthorization();
    const { oauth, entry, ended } = await signedIn({ fake, keychain: slow, now: () => now });
    now += 3_590_000;
    let release = () => {};
    gate = new Promise((resolve) => {
      release = resolve;
    });
    const late = oauth.access(entry());
    expect(await oauth.access(entry())).toBe('test-access-2');
    release();
    expect(await late).toBe('test-access-2');
    expect(fake.refreshes).toEqual(['test-refresh-1']);
    expect(entry().signedInAt).toBeTypeOf('number');
    expect(JSON.parse(keychain.kept.get('linear') ?? '{}').tokens.access).toBe('test-access-2');
    expect(ended.map((end) => end.outcome)).not.toContain('lost');
  });

  it('never writes back a refresh that read the grant while a sign-out was letting it go', async () => {
    let now = 1_000_000;
    let gate: Promise<void> | undefined;
    const keychain = fakeKeychain();
    const slow = new OAuthKeychain({
      available: true,
      run: async (args, input) => {
        if (args[0] === 'delete-generic-password' && gate) await gate;
        return keychain.run(args, input);
      },
      read: keychain.read,
    });
    const fake = new FakeAuthorization();
    const { oauth, entry } = await signedIn({ fake, keychain: slow, now: () => now });
    now += 3_590_000;
    let release = () => {};
    gate = new Promise((resolve) => {
      release = resolve;
    });
    const out = oauth.signOut('linear');
    const refreshing = oauth.access(entry());
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    expect(await out).toBe(true);
    expect(await refreshing).toBeNull();
    expect(keychain.kept.has('linear')).toBe(false);
  });

  it("never sends a server's token to the place its connection was made for once it moved", async () => {
    const sent: (string | null)[] = [];
    const fake = new FakeAuthorization();
    const { oauth, entry } = await signedIn({
      fake,
      fetch: async (url, init) => {
        sent.push(new Headers(init?.headers).get('authorization'));
        return fake.fetch(url, init);
      },
    });
    const old = oauth.fetchFor({ ...entry(), url: 'https://old.example.test/mcp' });
    sent.length = 0;
    expect((await old('https://old.example.test/mcp', { method: 'POST' })).status).toBe(404);
    expect(sent).toEqual([null]);
  });

  it('opens nothing when the sign-in page is no longer the one shown on the card', async () => {
    const fake = new FakeAuthorization();
    const { oauth, browser, entry } = made({ fake });
    expect(await oauth.discover(entry())).toEqual({ authorizationHost: 'auth.example.test' });
    expect(await oauth.forget('linear')).toBe(true);
    fake.options.authorizationEndpoint = 'https://elsewhere.example.test/authorize';
    expect(await oauth.signIn(entry(), { host: 'auth.example.test' })).toEqual({ refused: 'changed' });
    expect(browser).toEqual([]);
  });
});
