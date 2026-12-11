import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it } from 'vitest';

import { Always, alwaysWarning, checkAlwaysList } from '../../wrapper/always.ts';
import type { McpServerEntry } from '../../wrapper/extensions.ts';
import { ledger, settingLines } from '../../wrapper/setting-ledger.ts';
import { en, ja } from '../../wrapper/words/index.ts';
import { clientHeaders, FakeHarness, HOST, type Setup, setup } from './helpers.ts';

const MEMORY: McpServerEntry = { name: 'memory', type: 'stdio', command: 'memory-server' };

function memoryServer(text: string) {
  return () => {
    const server = new McpServer({ name: 'memory', version: '0.0.0' });
    server.registerResource('USER.md', 'memory:///USER.md', { mimeType: 'text/markdown' }, (uri) => ({
      contents: [{ uri: uri.href, text }],
    }));
    const [client, served] = InMemoryTransport.createLinkedPair();
    void server.connect(served);
    return client;
  };
}

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

function start(servers: McpServerEntry[] = [MEMORY], text = '- 猫の名前はモチ') {
  let always!: Always;
  current = setup(new FakeHarness(), {
    always: (dir) => {
      always = new Always({ dataDir: dir, servers: () => servers, transport: memoryServer(text) });
      return always;
    },
  });
  return { s: current, always };
}

describe('what Jarvis always loads', () => {
  it('makes SOUL.md from the starter once and keeps the owner’s edits', () => {
    const { s, always } = start();
    expect(readFileSync(join(s.dir, 'SOUL.md'), 'utf8')).toContain('# SOUL');
    writeFileSync(join(s.dir, 'SOUL.md'), '落ち着いて、率直に話す。\n');
    const again = new Always({ dataDir: s.dir, servers: () => [] });
    expect(again.soul()).toBe('Your SOUL.md, who you are and how you act:\n落ち着いて、率直に話す。');
    expect(always.fingerprint()).toContain('落ち着いて');
  });

  it.each([
    'former-soul.md',
    'former-soul-2.md',
    'former-soul-3.md',
    'former-soul-4.md',
    'former-soul-5.md',
    'former-soul-6.md',
  ])('brings a SOUL.md the owner never edited (%s) up to the new starter', (former) => {
    const { s } = start();
    const path = join(s.dir, 'SOUL.md');
    writeFileSync(path, readFileSync(join(import.meta.dirname, 'fixtures', former), 'utf8'));
    new Always({ dataDir: s.dir, servers: () => [] });
    expect(readFileSync(path, 'utf8')).toBe(
      readFileSync(join(import.meta.dirname, '..', '..', 'wrapper', 'SOUL.md'), 'utf8'),
    );
    expect(readFileSync(path, 'utf8')).not.toContain('Shall I restart Jarvis?');
    expect(readFileSync(path, 'utf8')).not.toContain('Short when short will do');
    expect(readFileSync(path, 'utf8')).not.toContain('said aloud');
  });

  it('loads the MCP resources the owner picked, in their order', async () => {
    const { always } = start([MEMORY, { ...MEMORY, name: 'notes' }]);
    always.list.write([{ server: 'memory', uri: 'memory:///USER.md' }]);
    const loaded = await always.load('main');
    expect(loaded.failed).toEqual([]);
    expect(loaded.text).toContain('<always source="memory:///USER.md（memory）">\n- 猫の名前はモチ\n</always>');
  });

  it('drops the files an older list held, and keeps the resources', () => {
    const { s, always } = start();
    writeFileSync(
      join(s.dir, 'always.json'),
      JSON.stringify({ items: [{ file: 'notes.md' }, { server: 'memory', uri: 'memory:///USER.md' }] }),
    );
    expect(always.list.read()).toEqual({ items: [{ server: 'memory', uri: 'memory:///USER.md' }] });
  });

  it('cuts nothing to a length', async () => {
    const long = 'あ'.repeat(50_000);
    const { always } = start([MEMORY], long);
    always.list.write([{ server: 'memory', uri: 'memory:///USER.md' }]);
    expect((await always.load('main')).text).toContain(long);
  });

  it('leaves out what it cannot read, names it, and goes on with the rest', async () => {
    const { always } = start();
    always.list.write([
      { server: 'gone', uri: 'gone:///USER.md' },
      { server: 'memory', uri: 'memory:///NOPE.md' },
      { server: 'memory', uri: 'memory:///USER.md' },
    ]);
    const loaded = await always.load('main');
    expect(loaded.text).toContain('猫の名前はモチ');
    expect(loaded.failed).toHaveLength(2);
    expect(loaded.failed[0]).toEqual({
      item: { server: 'gone', uri: 'gone:///USER.md' },
      why: { kind: 'no-server', server: 'gone' },
    });
    expect(loaded.failed[1]?.item).toEqual({ server: 'memory', uri: 'memory:///NOPE.md' });
    const warning = alwaysWarning(loaded.failed, ja);
    expect(warning).toMatch(
      /^常に読み込むもののうち、gone:\/\/\/USER\.md（gone）（MCP サーバー gone は追加されていません）、/,
    );
    expect(warning).toMatch(/を読めませんでした。ほかのものだけで続けます。$/);
    expect(alwaysWarning(loaded.failed, en)).toMatch(
      /^Couldn't read gone:\/\/\/USER\.md \(gone\) \(the MCP server gone hasn't been added\), /,
    );
  });

  it('says so when always.json is broken', async () => {
    const { s, always } = start();
    writeFileSync(join(s.dir, 'always.json'), '{"items": "USER.md"}');
    const loaded = await always.load('main');
    expect(loaded).toEqual({ text: '', failed: [{ why: { kind: 'list-broken' } }] });
    expect(alwaysWarning(loaded.failed, en)).toBe(
      "Couldn't read always.json (it isn't in the right shape) from what Jarvis always loads. Going on with the rest.",
    );
  });

  it('checks a list from the settings window', () => {
    expect(checkAlwaysList([{ server: 'memory', uri: 'memory:///USER.md' }], ja)).toEqual([
      { server: 'memory', uri: 'memory:///USER.md' },
    ]);
    const twice = { server: 'memory', uri: 'memory:///USER.md' };
    expect(checkAlwaysList([twice, twice], ja)).toBe('同じものが二度入っています。');
    expect(checkAlwaysList([{ server: 'memory', uri: 'USER.md' }], ja)).toMatch(/URI/);
    expect(checkAlwaysList([{ file: 'a.md' }], ja)).toMatch(/並べて/);
    expect(checkAlwaysList([twice, twice], en)).toBe('The same entry is in the list twice.');
  });

  it('is read and changed from the settings window with the install token only', async () => {
    const { s } = start();
    const unauthorized = await s.app.request('/always', { headers: { host: HOST } });
    expect(unauthorized.status).toBe(401);

    const put = await s.app.request('/settings/always_load', {
      method: 'PUT',
      headers: clientHeaders(),
      body: JSON.stringify({ value: [{ server: 'memory', uri: 'memory:///USER.md' }] }),
    });
    expect(put.status).toBe(200);
    expect(
      (await s.app.request('/settings/always_load', { method: 'PUT', headers: { host: HOST }, body: '{}' })).status,
    ).toBe(401);
    const got = await (await s.app.request('/always', { headers: clientHeaders() })).json();
    expect(got).toEqual({
      items: [{ server: 'memory', uri: 'memory:///USER.md' }],
      soul: join(s.dir, 'SOUL.md'),
      soulText: readFileSync(join(s.dir, 'SOUL.md'), 'utf8'),
      servers: [],
    });
    expect(existsSync(join(s.dir, 'always.json'))).toBe(true);

    const bad = await s.app.request('/settings/always_load', {
      method: 'PUT',
      headers: clientHeaders(),
      body: JSON.stringify({ value: [{ server: 'memory', uri: '' }] }),
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toHaveProperty('error');
  });

  it('keeps SOUL.md as the owner rewrites it in the settings window', async () => {
    const { s } = start();
    const put = (body: unknown) =>
      s.app.request('/settings/soul', { method: 'PUT', headers: clientHeaders(), body: JSON.stringify(body) });
    const kept = await put({ value: '人となり: 静かに話す。\n' });
    expect(kept.status).toBe(200);
    expect(await kept.json()).toEqual({ value: '人となり: 静かに話す。\n' });
    expect(readFileSync(join(s.dir, 'SOUL.md'), 'utf8')).toBe('人となり: 静かに話す。\n');
    expect((await put({ value: 'x'.repeat(50_001) })).status).toBe(400);
    expect((await put({})).status).toBe(400);
    expect(readFileSync(join(s.dir, 'SOUL.md'), 'utf8')).toBe('人となり: 静かに話す。\n');
    const refused = await s.app.request('/settings/soul', {
      method: 'PUT',
      headers: { host: HOST },
      body: JSON.stringify({ value: 'x' }),
    });
    expect(refused.status).toBe(401);
  });
});

describe('SOUL.md and the always-load list as settings_read shows them', () => {
  it('shows them whole, so a change passed back with setting_set keeps every character', () => {
    const { s, always } = start();
    const soul = `# SOUL\n${'落ち着いて、率直に話す。'.repeat(400)}\n`;
    writeFileSync(join(s.dir, 'SOUL.md'), soul);
    const items = Array.from({ length: 30 }, (_, n) => ({ server: 'memory', uri: `memory:///${'x'.repeat(90)}${n}` }));
    always.list.write(items);
    const lines = settingLines(ledger({ language: s.store, always }));
    const shown = (key: string) => {
      const line = lines.find((each) => each.startsWith(`${key}: `)) ?? '';
      return JSON.parse(line.slice(key.length + 2, line.lastIndexOf(' (choices: '))) as unknown;
    };
    expect(shown('soul')).toBe(soul);
    expect(shown('always_load')).toEqual(items);
  });
});

describe("the user's long-term memory", () => {
  it('comes first in what Jarvis always loads, and a note that cannot be read is said', async () => {
    const { s } = start([]);
    const withNote = new Always({ dataDir: s.dir, servers: () => [], memory: () => '- Aya is my sister\n' });
    const loaded = await withNote.load('main');
    expect(loaded.text).toContain("The user's long-term memory, MEMORY.md");
    expect(loaded.text).toContain('- Aya is my sister');
    expect(loaded.failed).toEqual([]);
    const empty = await new Always({ dataDir: s.dir, servers: () => [], memory: () => '  ' }).load('main');
    expect(empty.text).not.toContain('MEMORY.md');
    const broken = await new Always({
      dataDir: s.dir,
      servers: () => [],
      memory: () => {
        throw new Error('locked');
      },
    }).load('main');
    expect(broken.failed).toEqual([{ why: { kind: 'error', message: 'locked' } }]);
  });

  it("brings this conversation's last conversations, oldest first, after MEMORY.md", async () => {
    const { s } = start([]);
    const asked: string[] = [];
    const always = new Always({
      dataDir: s.dir,
      servers: () => [],
      memory: () => '- Aya is my sister',
      recent: (conversationId) => {
        asked.push(conversationId);
        return [
          [
            { at: '2026-12-07T21:00:00.000Z', speaker: 'user', text: 'PR を開いて' },
            { at: '2026-12-07T21:01:00.000Z', speaker: 'assistant', text: '開きました。' },
          ],
          [{ at: '2026-12-08T08:00:00.000Z', speaker: 'user', text: 'おはよう' }],
        ];
      },
    });
    const { text } = await always.load('main');
    expect(asked).toEqual(['main']);
    expect(text.indexOf('MEMORY.md')).toBeLessThan(text.indexOf('Your last 2 conversations'));
    expect(text).toContain(
      '<conversation started="2026-12-07T21:00:00.000Z">\nuser: PR を開いて\nyou: 開きました。\n</conversation>\n\n<conversation started="2026-12-08T08:00:00.000Z">',
    );
    const none = await new Always({ dataDir: s.dir, servers: () => [], recent: () => [] }).load('main');
    expect(none.text).not.toContain('conversations');
  });
});
