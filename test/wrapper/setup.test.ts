import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isApiKey, KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE, Keychain } from '../../wrapper/keychain.ts';
import { Setup } from '../../wrapper/setup.ts';
import { Share } from '../../wrapper/share.ts';
import { clientHeaders, FakeHarness, HOST, setup } from './helpers.ts';

/** Never a real key: made up here, in the shape the wrapper checks for. */
const FAKE_KEY = ['sk', 'ant', 'test', 'x'.repeat(40)].join('-');

/** Stands in for `security`: keeps whether an item is there, and what each call was given. */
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

const dirs: string[] = [];
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-home-'));
  dirs.push(dir);
  return dir;
}

describe('the API key in the Keychain', () => {
  it('hands the key to security on its standard input, never on its command line', async () => {
    const security = fakeSecurity();
    const keychain = new Keychain({ available: true, run: security.run });
    expect(await keychain.save(` ${FAKE_KEY}\n`)).toBe(true);
    const add = security.calls.find((call) => call.args[0] === '-i');
    expect(add?.args).toEqual(['-i']);
    expect(add?.input).toBe(`add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -w ${FAKE_KEY}\n`);
    for (const call of security.calls) expect(call.args.join(' ')).not.toContain(FAKE_KEY);
    // Whether one is kept is asked without its secret.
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
  function start(options: { available?: boolean; home?: string } = {}) {
    const security = fakeSecurity();
    let made!: Setup;
    const s = setup(new FakeHarness(), {
      setup: (dir, store) => {
        const keychain = new Keychain({ available: options.available ?? true, run: security.run });
        made = new Setup(store, { codeModeDefault: true, keyKept: () => keychain.presence() });
        return {
          setup: made,
          keychain,
          harness: 'claude-code',
          workDir: join(dir, 'work'),
          share: new Share({ home: options.home ?? home(), claudeBin: 'claude', run: async () => 1 }),
          servers: () => store.extensions().mcpServers,
        };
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

  it('starts on the owner’s own login, with Code Mode on and nothing done yet', async () => {
    const { s } = start();
    const answer = await (await request(s, '/setup')).json();
    expect(answer).toMatchObject({
      onboarded: false,
      auth: 'subscription',
      apiKey: { available: true, stored: false },
      codeMode: true,
      folderTrusted: false,
    });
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

    // Letting the key go goes back to the owner's own login.
    const removed = await request(s, '/setup/api-key', { method: 'DELETE' });
    expect(await removed.json()).toMatchObject({ auth: 'subscription', apiKey: { stored: false } });
  });

  it('goes back to the owner’s own login when the key was removed outside Jarvis', async () => {
    const { s, security, setup: made } = start();
    await request(s, '/setup/api-key', { method: 'PUT', body: JSON.stringify({ key: FAKE_KEY }) });
    await request(s, '/setup', { method: 'PUT', body: JSON.stringify({ auth: 'api-key' }) });
    // Removed in Keychain Access, not through Jarvis.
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
      { codeModeDefault: true, keyKept: async () => 'unknown' },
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
      { codeModeDefault: true, keyKept: () => new Promise((resolve) => (answer = resolve)) },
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

  it('keeps Code Mode, the trusted folder and the first-run steps', async () => {
    const { s, setup: made } = start();
    const response = await request(s, '/setup', {
      method: 'PUT',
      body: JSON.stringify({ codeMode: false, folderTrusted: true, onboarded: true }),
    });
    expect(await response.json()).toMatchObject({ codeMode: false, folderTrusted: true, onboarded: true });
    expect(made().codeMode()).toBe('off');
    expect(made().folderTrusted()).toBe(true);
    const unknown = await request(s, '/setup', { method: 'PUT', body: JSON.stringify({ model: 'x' }) });
    expect(unknown.status).toBe(400);
  });

  it('shares only stdio servers that need no variables', async () => {
    const at = home();
    mkdirSync(join(at, '.cursor'));
    const { s } = start({ home: at });
    s.store.setMcpServer({ name: 'notes', type: 'stdio', command: 'notes-mcp', args: ['--stdio'] });
    s.store.setMcpServer({ name: 'keyed', type: 'stdio', command: 'keyed-mcp', env: ['KEYED_TOKEN'] });
    const listed = (await (await request(s, '/setup/share')).json()) as { servers: unknown; clients: { id: string }[] };
    expect(listed.servers).toEqual([{ name: 'notes', command: 'notes-mcp --stdio' }]);
    expect(listed.clients.find((client: { id: string }) => client.id === 'cursor')).toMatchObject({ found: true });

    const shared = await request(s, '/setup/share', {
      method: 'POST',
      body: JSON.stringify({ server: 'notes', clients: ['cursor', 'gemini'] }),
    });
    expect(((await shared.json()) as { results: unknown }).results).toEqual({ cursor: 'added', gemini: 'not-found' });
    const keyed = await request(s, '/setup/share', {
      method: 'POST',
      body: JSON.stringify({ server: 'keyed', clients: ['cursor'] }),
    });
    expect(keyed.status).toBe(404);
  });
});

describe('sharing a server with the other AI tools', () => {
  const entry = { name: 'notes', type: 'stdio' as const, command: 'notes-mcp', args: ['--stdio'] };

  it('adds it to a JSON list and keeps everything else there', async () => {
    const at = home();
    mkdirSync(join(at, '.gemini'));
    const file = join(at, '.gemini', 'settings.json');
    writeFileSync(file, JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'x' } } }), { mode: 0o644 });
    const share = new Share({ home: at, claudeBin: 'claude', run: async () => 1 });
    expect(await share.add(entry, ['gemini'])).toEqual({ gemini: 'added' });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      theme: 'dark',
      mcpServers: { other: { command: 'x' }, notes: { command: 'notes-mcp', args: ['--stdio'] } },
    });
    expect(statSync(file).mode & 0o777).toBe(0o644);
    // Never over one of the same name.
    expect(await share.add(entry, ['gemini'])).toEqual({ gemini: 'already' });
  });

  it('shares no server whose command or arguments need a variable', async () => {
    const at = home();
    mkdirSync(join(at, '.cursor'));
    const share = new Share({ home: at, claudeBin: 'claude', run: async () => 1 });
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the variable reference is the point
    const needs = { ...entry, args: ['--folder', '${NOTES_FOLDER}'] };
    expect(await share.add(needs, ['cursor'])).toEqual({});
    expect(existsSync(join(at, '.cursor', 'mcp.json'))).toBe(false);
  });

  it('writes through a link to the list, keeping the link', async () => {
    const at = home();
    mkdirSync(join(at, '.cursor'));
    mkdirSync(join(at, 'dotfiles'));
    const target = join(at, 'dotfiles', 'mcp.json');
    writeFileSync(target, '{}');
    symlinkSync(target, join(at, '.cursor', 'mcp.json'));
    const share = new Share({ home: at, claudeBin: 'claude', run: async () => 1 });
    expect(await share.add(entry, ['cursor'])).toEqual({ cursor: 'added' });
    expect(lstatSync(join(at, '.cursor', 'mcp.json')).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(target, 'utf8'))).toMatchObject({ mcpServers: { notes: { command: 'notes-mcp' } } });
  });

  it('keeps a link whose list is not there yet, and writes the list where it points', async () => {
    const at = home();
    mkdirSync(join(at, '.cursor'));
    const target = join(at, 'dotfiles', 'cursor', 'mcp.json');
    symlinkSync(target, join(at, '.cursor', 'mcp.json'));
    const share = new Share({ home: at, claudeBin: 'claude', run: async () => 1 });
    expect(await share.add(entry, ['cursor'])).toEqual({ cursor: 'added' });
    expect(lstatSync(join(at, '.cursor', 'mcp.json')).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(target, 'utf8'))).toMatchObject({ mcpServers: { notes: { command: 'notes-mcp' } } });
  });

  it('finds a Codex server however its name is quoted, and leaves forms it does not read alone', async () => {
    const at = home();
    mkdirSync(join(at, '.codex'));
    const file = join(at, '.codex', 'config.toml');
    const share = new Share({ home: at, claudeBin: 'claude', run: async () => 1 });
    for (const text of [
      "[mcp_servers.'notes']\ncommand = 'x'\n",
      '[mcp_servers.notes.env]\nA = "b"\n',
      '["mcp_servers".notes]\ncommand = "x"\n',
      "[ 'mcp_servers' . \"notes\" ]\ncommand = 'x'\n",
    ]) {
      writeFileSync(file, text);
      expect(await share.add(entry, ['codex'])).toEqual({ codex: 'already' });
      expect(readFileSync(file, 'utf8')).toBe(text);
    }
    for (const unread of [
      '[mcp_servers]\nnotes = { command = "x" }\n',
      '["mcp_servers"]\nnotes = { command = "x" }\n',
      '"mcp_servers".notes.command = "x"\n',
      '[mcp_servers."n\\u006ftes"]\ncommand = "x"\n',
    ]) {
      writeFileSync(file, unread);
      expect(await share.add(entry, ['codex'])).toEqual({ codex: 'failed' });
      expect(readFileSync(file, 'utf8')).toBe(unread);
    }
  });

  it('leaves a file it cannot read as JSON alone', async () => {
    const at = home();
    mkdirSync(join(at, '.cursor'));
    const file = join(at, '.cursor', 'mcp.json');
    writeFileSync(file, '// mine\n{}');
    const share = new Share({ home: at, claudeBin: 'claude', run: async () => 1 });
    expect(await share.add(entry, ['cursor'])).toEqual({ cursor: 'failed' });
    expect(readFileSync(file, 'utf8')).toBe('// mine\n{}');
  });

  it('writes OpenCode’s own shape and Codex’s TOML', async () => {
    const at = home();
    mkdirSync(join(at, '.config', 'opencode'), { recursive: true });
    mkdirSync(join(at, '.codex'));
    writeFileSync(join(at, '.codex', 'config.toml'), 'model = "o4"\n');
    const share = new Share({ home: at, claudeBin: 'claude', run: async () => 1 });
    expect(await share.add(entry, ['opencode', 'codex'])).toEqual({ opencode: 'added', codex: 'added' });
    expect(JSON.parse(readFileSync(join(at, '.config', 'opencode', 'opencode.json'), 'utf8'))).toEqual({
      mcp: { notes: { type: 'local', command: ['notes-mcp', '--stdio'], enabled: true } },
    });
    expect(readFileSync(join(at, '.codex', 'config.toml'), 'utf8')).toBe(
      'model = "o4"\n\n[mcp_servers."notes"]\ncommand = "notes-mcp"\nargs = ["--stdio"]\n',
    );
    expect(await share.add(entry, ['codex'])).toEqual({ codex: 'already' });
  });

  it('asks the owner’s own Claude Code to add it to their user scope', async () => {
    const at = home();
    mkdirSync(join(at, '.claude'));
    const calls: string[][] = [];
    const share = new Share({
      home: at,
      claudeBin: 'claude',
      run: async (_file, args) => {
        calls.push([...args]);
        return 0;
      },
    });
    expect(await share.add(entry, ['claude-code'])).toEqual({ 'claude-code': 'added' });
    expect(calls).toEqual([['mcp', 'add', '--scope', 'user', 'notes', '--', 'notes-mcp', '--stdio']]);
    expect(existsSync(join(at, '.claude.json'))).toBe(false);
  });

  it('counts only an entry of the same name in Claude Code’s user scope as already there', async () => {
    const at = home();
    const config = { mcpServers: { notes: { command: 'x' } }, projects: { '/w': { mcpServers: { other: {} } } } };
    writeFileSync(join(at, '.claude.json'), JSON.stringify(config));
    const calls: string[][] = [];
    const share = new Share({
      home: at,
      claudeBin: 'claude',
      run: async (_file, args) => {
        calls.push([...args]);
        return 0;
      },
    });
    expect(await share.add(entry, ['claude-code'])).toEqual({ 'claude-code': 'already' });
    expect(await share.add({ ...entry, name: 'other' }, ['claude-code'])).toEqual({ 'claude-code': 'added' });
    expect(calls).toEqual([['mcp', 'add', '--scope', 'user', 'other', '--', 'notes-mcp', '--stdio']]);
  });
});
