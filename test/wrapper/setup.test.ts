import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { isApiKey, Keychain, KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE } from '../../wrapper/keychain.ts';
import { Plugins } from '../../wrapper/plugins.ts';
import { askFolders, Setup } from '../../wrapper/setup.ts';
import { clientHeaders, FakeHarness, HOST, setup } from './helpers.ts';

const FAKE_KEY = ['sk', 'ant', 'test', 'x'.repeat(40)].join('-');

function fakeSecurity() {
  const calls: { args: readonly string[]; input?: string }[] = [];
  let kept = false;
  const fake = {
    calls,
    run: null as unknown as (args: readonly string[], input?: string) => Promise<number>,
    refuseDelete: false,
  };
  const run = async (args: readonly string[], input?: string) => {
    calls.push({ args, input });
    if (args[0] === '-i') {
      if (input?.startsWith('add-generic-password ')) kept = true;
      return 0;
    }
    if (args[0] === 'find-generic-password') return kept ? 0 : 44;
    if (args[0] === 'delete-generic-password') {
      if (fake.refuseDelete) return 1;
      const was = kept;
      kept = false;
      return was ? 0 : 44;
    }
    return 1;
  };
  fake.run = run;
  return fake;
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe('the API key in the Keychain', () => {
  it('hands the key to security on its standard input, never on its command line', async () => {
    const security = fakeSecurity();
    const keychain = new Keychain({ available: true, run: security.run });
    expect(await keychain.save(` ${FAKE_KEY}\n`)).toBe(true);
    const add = security.calls.find((call) => call.args[0] === '-i');
    expect(add?.args).toEqual(['-i']);
    expect(add?.input).toBe(`add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -w ${FAKE_KEY}\n`);
    for (const call of security.calls) expect(call.args.join(' ')).not.toContain(FAKE_KEY);
    expect(security.calls.some((call) => call.args.includes('-w'))).toBe(false);
    expect(await keychain.stored()).toBe(true);
  });

  it('keeps nothing that is not an API key', async () => {
    const security = fakeSecurity();
    const keychain = new Keychain({ available: true, run: security.run });
    expect(await keychain.save('hunter2')).toBe(false);
    expect(await keychain.save('sk-ant-short')).toBe(false);
    expect(await keychain.save(`${FAKE_KEY} -w other`)).toBe(false);
    expect(security.calls).toEqual([]);
    expect(isApiKey(FAKE_KEY)).toBe(true);
  });

  it('keeps nothing off macOS', async () => {
    const security = fakeSecurity();
    const keychain = new Keychain({ available: false, run: security.run });
    expect(await keychain.save(FAKE_KEY)).toBe(false);
    expect(await keychain.stored()).toBe(false);
    expect(security.calls).toEqual([]);
  });
});

describe('the setup routes', () => {
  function start(options: { available?: boolean } = {}) {
    const security = fakeSecurity();
    let made!: Setup;
    const s = setup(new FakeHarness(), {
      setup: (_dir, store) => {
        const keychain = new Keychain({ available: options.available ?? true, run: security.run });
        made = new Setup(store, { keyKept: () => keychain.presence() });
        return { setup: made, keychain, harness: 'claude-code' };
      },
    });
    cleanups.push(s.cleanup);
    return { s, security, setup: () => made };
  }

  const request = (s: ReturnType<typeof start>['s'], path: string, init: RequestInit = {}) =>
    s.app.request(path, { ...init, headers: clientHeaders() });

  it('needs the install token', async () => {
    const { s } = start();
    const response = await s.app.request('/setup', { headers: { host: HOST } });
    expect(response.status).toBe(401);
  });

  it('starts on the owner’s own login, with nothing done yet', async () => {
    const { s } = start();
    const answer = await (await request(s, '/setup')).json();
    expect(answer).toEqual({
      onboarded: false,
      harness: 'claude-code',
      auth: 'subscription',
      permissionMode: 'auto',
      idleMinutes: 30,
      networkHosts: [],
      outsideCommands: [],
      frameReads: [],
      apiKey: { available: true, stored: false },
    });
  });

  it('keeps the hosts the owner lets commands reach, shows them and takes them back', async () => {
    const { s, setup: made } = start();
    const add = (host: string) =>
      request(s, '/setup/network-hosts', { method: 'POST', body: JSON.stringify({ host }) });
    expect(await (await add(' Registry.NPMJS.org ')).json()).toMatchObject({ networkHosts: ['registry.npmjs.org'] });
    expect(await (await add('*.github.com')).json()).toMatchObject({
      networkHosts: ['registry.npmjs.org', '*.github.com'],
    });
    expect(await (await add('registry.npmjs.org')).json()).toMatchObject({
      networkHosts: ['registry.npmjs.org', '*.github.com'],
    });
    for (const wrong of ['https://example.com', 'example.com/path', 'example.com:443', '*', 'localhost', '-a.com']) {
      expect((await add(wrong)).status).toBe(400);
    }
    expect(made().networkHosts()).toEqual(['registry.npmjs.org', '*.github.com']);
    const removed = await request(s, `/setup/network-hosts/${encodeURIComponent('*.github.com')}`, {
      method: 'DELETE',
    });
    expect(await removed.json()).toMatchObject({ networkHosts: ['registry.npmjs.org'] });
    const missing = await request(s, '/setup/network-hosts/example.com', { method: 'DELETE' });
    expect(missing.status).toBe(404);
  });

  it('lists the commands and frame reads always allowed, and takes each back', async () => {
    const { s, setup: made } = start();
    made().allowOutsideCommand({ command: 'gh pr view 199', more: false });
    made().allowOutsideCommand({ command: 'gh pr', more: true });
    made().frameReads.add({
      frame: 'f-0000abcd',
      title: 'Pull requests',
      host: 'api.github.com',
    });
    expect(await (await request(s, '/setup')).json()).toMatchObject({
      outsideCommands: [
        { command: 'gh pr view 199', more: false },
        { command: 'gh pr', more: true },
      ],
      frameReads: [{ frame: 'f-0000abcd', title: 'Pull requests', host: 'api.github.com' }],
    });
    const removeCommand = (rule: unknown) =>
      request(s, '/setup/outside-commands', { method: 'DELETE', body: JSON.stringify(rule) });
    expect(await (await removeCommand({ command: 'gh pr', more: true })).json()).toMatchObject({
      outsideCommands: [{ command: 'gh pr view 199', more: false }],
    });
    expect((await removeCommand({ command: 'gh pr', more: true })).status).toBe(404);
    expect((await removeCommand({ command: 'gh', more: 'yes' })).status).toBe(400);
    const removeRead = (read: unknown) =>
      request(s, '/setup/frame-reads', { method: 'DELETE', body: JSON.stringify(read) });
    expect((await removeRead({ frame: 'f-0000ffff', title: 'Pull requests', host: 'api.github.com' })).status).toBe(
      404,
    );
    expect(
      await (await removeRead({ frame: 'f-0000abcd', title: 'Pull requests', host: 'api.github.com' })).json(),
    ).toMatchObject({
      frameReads: [],
    });
    expect(made().outsideCommands()).toEqual([{ command: 'gh pr view 199', more: false }]);
  });

  it('allows at most 100 hosts', () => {
    const store = new Map<string, string>();
    const made = new Setup({
      setting: (key) => store.get(key) ?? null,
      setSetting: (key, value) => void store.set(key, value),
    });
    for (let i = 0; i < 100; i++) expect(made.allowHost(`h${i}.example.com`)).toBe('added');
    expect(made.allowHost('one-more.example.com')).toBe('full');
    expect(made.networkHosts()).toHaveLength(100);
  });

  it('keeps the minutes of silence before a new conversation, 30 until picked, 0 for never', async () => {
    const { s, setup: made } = start();
    expect(made().idleMinutes()).toBe(30);
    const picked = await request(s, '/settings/idle_minutes', { method: 'PUT', body: JSON.stringify({ value: 0 }) });
    expect(await picked.json()).toEqual({ value: 0 });
    expect(made().idleMinutes()).toBe(0);
    expect(await (await request(s, '/setup')).json()).toMatchObject({ idleMinutes: 0 });
    const wrong = await request(s, '/settings/idle_minutes', { method: 'PUT', body: JSON.stringify({ value: 7 }) });
    expect(wrong.status).toBe(400);
    expect(made().idleMinutes()).toBe(0);
    const old = await request(s, '/setup', { method: 'PUT', body: JSON.stringify({ idleMinutes: 10 }) });
    expect(old.status).toBe(400);
  });

  it('keeps dictation on until the owner turns it off', async () => {
    const { s, setup: made } = start();
    expect(made().dictation()).toBe(true);
    const off = await request(s, '/settings/dictation', { method: 'PUT', body: JSON.stringify({ value: false }) });
    expect(await off.json()).toEqual({ value: false });
    expect(made().dictation()).toBe(false);
    expect(await (await request(s, '/settings')).json()).toMatchObject({ dictation: false });
  });

  it('takes no memory pick: Jarvis’s memory is its plugin, picked with the plugins', async () => {
    const { s } = start();
    const refused = await request(s, '/setup', { method: 'PUT', body: JSON.stringify({ memory: 'claude-code' }) });
    expect(refused.status).toBe(400);
  });

  it('keeps the permission mode the owner picks, auto until then', async () => {
    const { s, setup: made } = start();
    expect(made().permissionMode()).toBe('auto');
    const put = (value: string) =>
      request(s, '/settings/permission_mode', { method: 'PUT', body: JSON.stringify({ value }) });
    expect(await (await put('default')).json()).toEqual({ value: 'default' });
    expect(made().permissionMode()).toBe('default');
    expect((await put('dontAsk')).status).toBe(400);
    expect(made().permissionMode()).toBe('default');
    expect(await (await put('bypassPermissions')).json()).toEqual({ value: 'bypassPermissions' });
  });

  it('starts in the wrapper’s permission mode until the owner picks one', () => {
    const store = new Map<string, string>();
    const made = new Setup(
      { setting: (key) => store.get(key) ?? null, setSetting: (key, value) => void store.set(key, value) },
      { permissionMode: 'acceptEdits' },
    );
    expect(made.permissionMode()).toBe('acceptEdits');
    made.setPermissionMode('auto');
    expect(made.permissionMode()).toBe('auto');
  });

  it('keeps a key without ever answering it, and only then lets the owner pick it', async () => {
    const { s, setup: made } = start();
    const early = await request(s, '/setup', { method: 'PUT', body: JSON.stringify({ auth: 'api-key' }) });
    expect(early.status).toBe(409);

    const kept = await request(s, '/setup/api-key', { method: 'PUT', body: JSON.stringify({ key: FAKE_KEY }) });
    expect(kept.status).toBe(200);
    const text = await kept.text();
    expect(text).not.toContain(FAKE_KEY);
    expect(JSON.parse(text).apiKey).toEqual({ available: true, stored: true });

    const picked = await request(s, '/setup', { method: 'PUT', body: JSON.stringify({ auth: 'api-key' }) });
    expect(await picked.json()).toMatchObject({ auth: 'api-key' });
    expect(made().auth()).toBe('api-key');

    const removed = await request(s, '/setup/api-key', { method: 'DELETE' });
    expect(await removed.json()).toMatchObject({ auth: 'subscription', apiKey: { stored: false } });
  });

  it('goes back to the owner’s own login when the key was removed outside Jarvis', async () => {
    const { s, security, setup: made } = start();
    await request(s, '/setup/api-key', { method: 'PUT', body: JSON.stringify({ key: FAKE_KEY }) });
    await request(s, '/setup', { method: 'PUT', body: JSON.stringify({ auth: 'api-key' }) });
    await security.run(['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT]);
    await made().check();
    expect(made().auth()).toBe('subscription');
    expect(await (await request(s, '/setup')).json()).toMatchObject({
      auth: 'subscription',
      apiKey: { stored: false },
    });
  });

  it('keeps the API key picked when the Keychain cannot be asked', async () => {
    const store = new Map<string, string>();
    const made = new Setup(
      { setting: (key) => store.get(key) ?? null, setSetting: (key, value) => void store.set(key, value) },
      { keyKept: async () => 'unknown' },
    );
    made.setAuth('api-key');
    await made.check();
    expect(made.auth()).toBe('api-key');
  });

  it('never undoes a pick made while the Keychain was being asked', async () => {
    const store = new Map<string, string>();
    let answer!: (presence: 'absent') => void;
    const made = new Setup(
      { setting: (key) => store.get(key) ?? null, setSetting: (key, value) => void store.set(key, value) },
      { keyKept: () => new Promise((resolve) => (answer = resolve)) },
    );
    made.setAuth('api-key');
    const checking = made.check();
    made.setAuth('api-key');
    answer('absent');
    await checking;
    expect(made.auth()).toBe('api-key');
  });

  it('keeps the API key picked when letting it go failed', async () => {
    const { s, security, setup: made } = start();
    await request(s, '/setup/api-key', { method: 'PUT', body: JSON.stringify({ key: FAKE_KEY }) });
    await request(s, '/setup', { method: 'PUT', body: JSON.stringify({ auth: 'api-key' }) });
    security.refuseDelete = true;
    const removed = await request(s, '/setup/api-key', { method: 'DELETE' });
    expect(removed.status).toBe(500);
    expect(made().auth()).toBe('api-key');
  });

  it('refuses what is no key', async () => {
    const { s } = start();
    const response = await request(s, '/setup/api-key', { method: 'PUT', body: JSON.stringify({ key: 'hunter2' }) });
    expect(response.status).toBe(400);
  });

  it('says there is no Keychain off macOS', async () => {
    const { s } = start({ available: false });
    const response = await request(s, '/setup/api-key', { method: 'PUT', body: JSON.stringify({ key: FAKE_KEY }) });
    expect(response.status).toBe(501);
  });

  it('keeps the first-run steps, and takes no Code Mode or folder choice', async () => {
    const { s } = start();
    const response = await request(s, '/setup', { method: 'PUT', body: JSON.stringify({ onboarded: true }) });
    expect(await response.json()).toMatchObject({ onboarded: true });
    for (const body of [{ model: 'x' }, { codeMode: false }, { folderTrusted: true }]) {
      const refused = await request(s, '/setup', { method: 'PUT', body: JSON.stringify(body) });
      expect(refused.status).toBe(400);
    }
  });
});

describe('the folders macOS guards', () => {
  it('reads each one once and answers only whether it could be read', async () => {
    const read: string[] = [];
    const access = await askFolders('/Users/owner', async (path) => {
      read.push(path);
      if (path.endsWith('Documents')) throw Object.assign(new Error('not permitted'), { code: 'EPERM' });
      if (path.endsWith('Downloads')) throw Object.assign(new Error('no such folder'), { code: 'ENOENT' });
      return ['secret.txt'];
    });
    expect(access).toEqual({ desktop: 'granted', documents: 'denied', downloads: 'missing' });
    expect(read).toEqual(['/Users/owner/Desktop', '/Users/owner/Documents', '/Users/owner/Downloads']);
    expect(JSON.stringify(access)).not.toContain('secret');
  });

  it('is only there on a Mac', async () => {
    const s = setup(new FakeHarness(), {
      setup: (_dir, store) => ({
        setup: new Setup(store),
        keychain: new Keychain({ available: false, run: async () => 1 }),
        harness: 'claude-code',
        mac: { accessibility: async () => 'unknown', guide: async () => false },
      }),
    });
    cleanups.push(s.cleanup);
    const response = await s.app.request('/setup/mac/folders', { method: 'POST', headers: clientHeaders() });
    expect(response.status).toBe(404);
  });

  it('answers what the Mac said', async () => {
    const s = setup(new FakeHarness(), {
      setup: (_dir, store) => ({
        setup: new Setup(store),
        keychain: new Keychain({ available: false, run: async () => 1 }),
        harness: 'claude-code',
        mac: {
          accessibility: async () => 'granted',
          guide: async () => true,
          folders: async () => ({ desktop: 'granted', documents: 'granted', downloads: 'denied' }),
        },
      }),
    });
    cleanups.push(s.cleanup);
    const response = await s.app.request('/setup/mac/folders', { method: 'POST', headers: clientHeaders() });
    expect(await response.json()).toEqual({
      folders: { desktop: 'granted', documents: 'granted', downloads: 'denied' },
    });
  });
});

describe('the plugin picks', () => {
  it('sit behind the install token, under the setup routes', async () => {
    const s = setup(new FakeHarness(), {
      setup: (dir, store) => ({
        setup: new Setup(store),
        keychain: new Keychain({ available: false, run: async () => 1 }),
        harness: 'claude-code',
        plugins: new Plugins({ store, claudePluginsDir: join(dir, 'nothing-here'), harness: 'claude-code' }),
      }),
    });
    cleanups.push(s.cleanup);
    expect((await s.app.request('/setup/plugins', { headers: { host: HOST } })).status).toBe(401);
    const response = await s.app.request('/setup/plugins', { headers: clientHeaders() });
    expect(await response.json()).toEqual({
      harness: 'claude-code',
      chosen: false,
      owned: [],
    });
  });
});

describe("Jarvis's Chrome extension in the settings window", () => {
  function start(reveal: boolean) {
    let revealed = 0;
    const s = setup(new FakeHarness(), {
      setup: (_dir, store) => ({
        setup: new Setup(store),
        keychain: new Keychain({ available: false, run: async () => 1 }),
        harness: 'claude-code',
        chrome: {
          status: () => ({ extension: 'not-connected', folder: '/data/chrome-extension' }),
          reveal: async () => {
            revealed++;
            return reveal;
          },
        },
      }),
    });
    cleanups.push(s.cleanup);
    return { s, revealed: () => revealed };
  }

  it('says whether the extension is connected and where its folder is, behind the install token', async () => {
    const { s } = start(true);
    expect((await s.app.request('/setup/chrome', { headers: { host: HOST } })).status).toBe(401);
    const response = await s.app.request('/setup/chrome', { headers: clientHeaders() });
    expect(await response.json()).toEqual({ extension: 'not-connected', folder: '/data/chrome-extension' });
  });

  it('shows the folder in the Finder, and says when it could not', async () => {
    const shown = start(true);
    const opened = await shown.s.app.request('/setup/chrome/folder', { method: 'POST', headers: clientHeaders() });
    expect(opened.status).toBe(204);
    expect(shown.revealed()).toBe(1);
    const failed = start(false);
    const refused = await failed.s.app.request('/setup/chrome/folder', { method: 'POST', headers: clientHeaders() });
    expect(await refused.json()).toEqual({ error: 'not-opened' });
  });
});
