import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it } from 'vitest';

import { Always, alwaysWarning, checkAlwaysList } from '../../wrapper/always.ts';
import type { McpServerEntry } from '../../wrapper/extensions.ts';
import { en, ja } from '../../wrapper/words/index.ts';
import { clientHeaders, FakeHarness, HOST, type Setup, setup } from './helpers.ts';

const MEMORY: McpServerEntry = { name: 'memory', type: 'stdio', command: 'memory-server' };

/** A server the owner added that offers one resource, reached in memory. */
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

  it('loads files and MCP resources in the owner’s order, none of them treated specially', async () => {
    const { s, always } = start();
    writeFileSync(join(s.dir, 'notes.md'), '週末は山に行く\n');
    always.list.write([{ server: 'memory', uri: 'memory:///USER.md' }, { file: 'notes.md' }]);
    const loaded = await always.load();
    expect(loaded.failed).toEqual([]);
    expect(loaded.text).toContain('<always source="memory:///USER.md（memory）">\n- 猫の名前はモチ\n</always>');
    expect(loaded.text.indexOf('猫の名前')).toBeLessThan(loaded.text.indexOf('週末は山'));
  });

  it('cuts nothing to a length', async () => {
    const long = 'あ'.repeat(50_000);
    const { always } = start([MEMORY], long);
    always.list.write([{ server: 'memory', uri: 'memory:///USER.md' }]);
    expect((await always.load()).text).toContain(long);
  });

  it('leaves out what it cannot read, names it, and goes on with the rest', async () => {
    const { s, always } = start();
    writeFileSync(join(s.dir, 'notes.md'), '週末は山に行く\n');
    always.list.write([
      { file: 'missing.md' },
      { server: 'gone', uri: 'gone:///USER.md' },
      { server: 'memory', uri: 'memory:///NOPE.md' },
      { file: 'notes.md' },
    ]);
    const loaded = await always.load();
    expect(loaded.text).toContain('週末は山に行く');
    expect(loaded.failed).toHaveLength(3);
    expect(loaded.failed[0]).toEqual({ item: { file: 'missing.md' }, why: { kind: 'missing', name: 'missing.md' } });
    expect(loaded.failed[1]).toEqual({
      item: { server: 'gone', uri: 'gone:///USER.md' },
      why: { kind: 'no-server', server: 'gone' },
    });
    expect(loaded.failed[2]?.item).toEqual({ server: 'memory', uri: 'memory:///NOPE.md' });
    const warning = alwaysWarning(loaded.failed, ja);
    expect(warning).toContain('gone:///USER.md（gone）（MCP サーバー gone は足されていません）');
    expect(warning).toMatch(/^常に読み込むもののうち、missing\.md（missing\.md が見つからないか、読めません）、/);
    expect(warning).toMatch(/を読めませんでした。ほかのものだけで続けます。$/);
    expect(alwaysWarning(loaded.failed, en)).toMatch(
      /^Couldn't read missing\.md \(missing\.md isn't there or can't be read\), gone:\/\/\/USER\.md \(gone\) \(the MCP server gone hasn't been added\), /,
    );
  });

  it('says so when always.json is broken', async () => {
    const { s, always } = start();
    writeFileSync(join(s.dir, 'always.json'), '{"items": "USER.md"}');
    const loaded = await always.load();
    expect(loaded).toEqual({ text: '', failed: [{ why: { kind: 'list-broken' } }] });
    expect(alwaysWarning(loaded.failed, en)).toBe(
      "Couldn't read always.json (it isn't in the right shape) from what Jarvis always loads. Going on with the rest.",
    );
  });

  it('checks a list from the settings window', () => {
    expect(checkAlwaysList([{ file: '~/notes.md' }, { server: 'seahorse', uri: 'seahorse:///USER.md' }], ja)).toEqual([
      { file: '~/notes.md' },
      { server: 'seahorse', uri: 'seahorse:///USER.md' },
    ]);
    expect(checkAlwaysList([{ file: 'a.md' }, { file: 'a.md' }], ja)).toBe('同じものが二度入っています。');
    expect(checkAlwaysList([{ server: 'seahorse', uri: 'USER.md' }], ja)).toMatch(/URI/);
    expect(checkAlwaysList([{ file: 'a.md', extra: 1 }], ja)).toMatch(/並べて/);
    expect(checkAlwaysList([{ file: 'a.md' }, { file: 'a.md' }], en)).toBe('The same entry is in the list twice.');
  });

  it('is read and changed from the settings window with the install token only', async () => {
    const { s } = start();
    const unauthorized = await s.app.request('/always', { headers: { host: HOST } });
    expect(unauthorized.status).toBe(401);

    const put = await s.app.request('/always', {
      method: 'PUT',
      headers: clientHeaders(),
      body: JSON.stringify({ items: [{ server: 'memory', uri: 'memory:///USER.md' }, { file: 'notes.md' }] }),
    });
    expect(put.status).toBe(200);
    const got = await (await s.app.request('/always', { headers: clientHeaders() })).json();
    expect(got).toEqual({
      items: [{ server: 'memory', uri: 'memory:///USER.md' }, { file: 'notes.md' }],
      soul: join(s.dir, 'SOUL.md'),
      servers: [],
    });
    expect(existsSync(join(s.dir, 'always.json'))).toBe(true);

    const bad = await s.app.request('/always', {
      method: 'PUT',
      headers: clientHeaders(),
      body: JSON.stringify({ items: [{ file: '' }] }),
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toHaveProperty('error');
  });
});
