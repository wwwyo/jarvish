// The talk in the memory's raw log: what the owner says and what Jarvis answers, written with `memory log`.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { scriptRuntime } from '../../wrapper/bundled.ts';
import { Conversations } from '../../wrapper/conversations.ts';
import type { JarvisEvent } from '../../wrapper/events.ts';
import { MemoryLog, type MemoryLogProgram } from '../../wrapper/memory-log.ts';
import { pluginMcpServers, Plugins } from '../../wrapper/plugins.ts';
import { Store } from '../../wrapper/store.ts';
import { FakeHarness, waitFor } from './helpers.ts';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), 'jarvis-memory-log-'));
  folders.push(made);
  return made;
}

function write(path: string, content: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
}

const PROGRAM: MemoryLogProgram = { command: '/app/jarvis-wrapper', args: ['/p/server/memory.mjs', 'log'], env: {} };

/** A MemoryLog that keeps what it would write, by line. */
function kept(program: () => MemoryLogProgram | null = () => PROGRAM) {
  const lines: unknown[] = [];
  const log = new MemoryLog({
    program,
    write: async (_program, input) => {
      for (const line of input.trim().split('\n')) lines.push(JSON.parse(line));
    },
  });
  const feed = (events: JarvisEvent[], conversation = 'c1') => {
    for (const event of events) log.observe(conversation, event);
  };
  return { log, lines, feed };
}

describe('what goes in the raw log', () => {
  it('keeps what the owner said and the whole reply, its parts around steps as paragraphs', async () => {
    const { log, lines, feed } = kept();
    feed([
      { type: 'turn-start', turnId: 't1', text: '明日の天気は？' },
      { type: 'text-delta', turnId: 't1', text: '調べます。' },
      { type: 'text-end', turnId: 't1' },
      { type: 'tool', turnId: 't1', phase: 'start', toolUseId: 'u1', name: 'WebSearch', label: '検索' },
      { type: 'text-delta', turnId: 't1', text: '明日は晴れ' },
      { type: 'text-delta', turnId: 't1', text: 'です。' },
      { type: 'turn-end', turnId: 't1', reason: 'completed' },
    ] as JarvisEvent[]);
    await log.flushed();
    expect(lines).toEqual([
      { speaker: 'owner', text: '明日の天気は？', client: 'jarvis', conversation: 'c1' },
      { speaker: 'assistant', text: '調べます。\n\n明日は晴れです。', client: 'jarvis', conversation: 'c1' },
    ]);
  });

  it('keeps a link Jarvis gave as its words and its address, plain', async () => {
    const { log, lines, feed } = kept();
    feed([
      { type: 'turn-start', turnId: 't1', text: 'ドキュメントどこ？' },
      { type: 'text-delta', turnId: 't1', text: '[ドキュメント](https://example.com/docs) にあります。' },
      { type: 'turn-end', turnId: 't1', reason: 'completed' },
    ] as JarvisEvent[]);
    await log.flushed();
    expect(lines.at(-1)).toEqual({
      speaker: 'assistant',
      text: 'ドキュメント (https://example.com/docs) にあります。',
      client: 'jarvis',
      conversation: 'c1',
    });
  });

  it('keeps words said to a question, and a reply the owner cut off', async () => {
    const { log, lines, feed } = kept();
    feed([
      { type: 'turn-start', turnId: 't1', text: 'ファイルを消して' },
      { type: 'ask-closed', askId: 'a1', choice: 'allow', by: 'person', heard: 'いいよ' },
      { type: 'ask-closed', askId: 'a2', choice: null, by: 'words', heard: 'やっぱり別のにして' },
      // Clicked: no words.
      { type: 'ask-closed', askId: 'a3', choice: 'allow', by: 'person' },
      // Picked nothing and started a turn of their own: kept with that turn, not twice.
      { type: 'ask-closed', askId: 'a4', choice: null, by: 'person', heard: '今日の予定は' },
      { type: 'text-delta', turnId: 't1', text: '消しま' },
      { type: 'turn-end', turnId: 't1', reason: 'aborted' },
      { type: 'turn-start', turnId: 't2', text: '今日の予定は' },
      // A turn with no words: nothing for Jarvis.
      { type: 'turn-end', turnId: 't2', reason: 'failed' },
    ]);
    await log.flushed();
    expect(lines.map((line) => [(line as { speaker: string }).speaker, (line as { text: string }).text])).toEqual([
      ['owner', 'ファイルを消して'],
      ['owner', 'いいよ'],
      ['owner', 'やっぱり別のにして'],
      ['assistant', '消しま'],
      ['owner', '今日の予定は'],
    ]);
  });

  it('keeps words said while Jarvis worked, in the order they came', async () => {
    const { log, lines, feed } = kept();
    feed([
      { type: 'turn-start', turnId: 't1', text: 'ファイルを整理して' },
      { type: 'text-delta', turnId: 't1', text: '整理します。' },
      { type: 'turn-add', turnId: 't1', text: '画像は残して' },
      { type: 'text-delta', turnId: 't1', text: '画像は残しました。' },
      { type: 'turn-end', turnId: 't1', reason: 'completed' },
    ]);
    await log.flushed();
    expect(lines.map((line) => [(line as { speaker: string }).speaker, (line as { text: string }).text])).toEqual([
      ['owner', 'ファイルを整理して'],
      ['assistant', '整理します。'],
      ['owner', '画像は残して'],
      ['assistant', '画像は残しました。'],
    ]);
  });

  it('keeps nothing while the memory is off', async () => {
    const { log, lines, feed } = kept(() => null);
    feed([
      { type: 'turn-start', turnId: 't1', text: 'こんにちは' },
      { type: 'text-delta', turnId: 't1', text: 'こんにちは。' },
      { type: 'turn-end', turnId: 't1', reason: 'completed' },
    ]);
    await log.flushed();
    expect(lines).toEqual([]);
  });

  it('goes on after a write that failed, saying so without the words', async () => {
    const said: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void said.push(args.join(' '));
    try {
      let calls = 0;
      const written: string[] = [];
      const log = new MemoryLog({
        program: () => PROGRAM,
        write: async (_program, input) => {
          calls += 1;
          if (calls === 1) throw new Error('exit 1');
          written.push(input);
        },
      });
      log.observe('c1', { type: 'turn-start', turnId: 't1', text: '秘密の話' });
      await log.flushed();
      log.observe('c1', { type: 'turn-start', turnId: 't2', text: '次の話' });
      await log.flushed();
      expect(written.join('')).toContain('次の話');
      expect(said.join('\n')).toContain('exit 1');
      expect(said.join('\n')).not.toContain('秘密の話');
    } finally {
      console.error = original;
    }
  });
});

/** The memory plugin as Jarvis fetches it, with a stand-in `memory` that writes what it is given to `got.jsonl`. */
function memoryPlugin(into: string): void {
  write(join(into, '.claude-plugin', 'marketplace.json'), {
    name: 'memory',
    owner: { name: 'someone' },
    plugins: [{ name: 'memory', source: './integrations/claude-code' }],
  });
  const plugin = join(into, 'integrations', 'claude-code');
  write(join(plugin, '.claude-plugin', 'plugin.json'), { name: 'memory', version: '1.0.0' });
  write(join(plugin, '.mcp.json'), {
    mcpServers: { memory: { command: 'node', args: [`${'$'}{CLAUDE_PLUGIN_ROOT}/server/memory.mjs`] } },
  });
  write(
    join(plugin, 'server', 'memory.mjs'),
    [
      "import { appendFileSync, readFileSync } from 'node:fs';",
      "import { join } from 'node:path';",
      "if (process.argv[2] !== 'log') process.exit(2);",
      "appendFileSync(join(import.meta.dirname, 'got.jsonl'), readFileSync(0, 'utf8'));",
    ].join('\n'),
  );
}

function plugins(data: string): Plugins {
  const kept = new Map<string, string>();
  return new Plugins({
    store: { setting: (key) => kept.get(key) ?? null, setSetting: (key, value) => void kept.set(key, value) },
    folder: join(data, 'plugins'),
    claudePluginsDir: join(data, 'none'),
    harness: 'claude-code',
    download: async (_from, into) => memoryPlugin(into),
  });
}

describe('the memory plugin', () => {
  it('gives `memory log` only while it is on and fetched, on the runtime Jarvis runs', async () => {
    const data = folder();
    const made = plugins(data);
    expect(made.memoryLogProgram()).toBeNull();
    expect(made.keepsMemoryLog()).toBe(false);
    await made.set({ offered: ['memory'], carried: [] });
    const server = join(data, 'plugins', 'memory', 'integrations', 'claude-code', 'server', 'memory.mjs');
    expect(made.memoryLogProgram()).toEqual({ command: process.execPath, args: [server, 'log'], env: {} });
    expect(made.keepsMemoryLog()).toBe(true);
    // In the app, the app's own executable acting as Bun: no Node needed.
    expect(made.memoryLogProgram(scriptRuntime(true))).toEqual({
      command: process.execPath,
      args: [server, 'log'],
      env: { BUN_BE_BUN: '1' },
    });
    expect(made.ownDirs()).toEqual([join(data, 'plugins', 'memory', 'integrations', 'claude-code')]);
    await made.set({ offered: [], carried: [] });
    expect(made.memoryLogProgram()).toBeNull();
    expect(made.ownDirs()).toEqual([]);
  });

  it("runs a plugin's node on the runtime given, keeping its own env", () => {
    const dir = folder();
    write(join(dir, '.claude-plugin', 'plugin.json'), { name: 'memory' });
    write(join(dir, '.mcp.json'), {
      mcpServers: { memory: { command: 'node', args: ['s.mjs'], env: { MEMORY_DIR: '/m' } }, other: { command: 'x' } },
    });
    expect(pluginMcpServers(dir, dir, { command: '/app/jarvis-wrapper', env: { BUN_BE_BUN: '1' } })).toEqual({
      plugin_memory_memory: {
        command: '/app/jarvis-wrapper',
        args: ['s.mjs'],
        env: { MEMORY_DIR: '/m', BUN_BE_BUN: '1' },
      },
      plugin_memory_other: { command: 'x' },
    });
    expect(pluginMcpServers(dir, dir).plugin_memory_memory).toMatchObject({ command: 'node' });
  });

  it("puts the owner's words and Jarvis's reply in the raw log through the plugin's own `memory log`", async () => {
    const data = folder();
    const made = plugins(data);
    await made.set({ offered: ['memory'], carried: [] });
    const store = new Store(join(data, 'jarvis.sqlite'));
    const memoryLog = new MemoryLog({ program: () => made.memoryLogProgram() });
    const conversations = new Conversations({
      store,
      harness: new FakeHarness(),
      mcpUrl: 'http://127.0.0.1:8790/mcp',
      memoryLog,
    });
    try {
      await conversations.send('c1', 'トマトに毎朝水をやる', 'k1');
      await waitFor(() => store.events('c1', 0).some((event) => event.type === 'turn-end'));
      await memoryLog.flushed();
      const got = join(data, 'plugins', 'memory', 'integrations', 'claude-code', 'server', 'got.jsonl');
      const lines = readFileSync(got, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      expect(lines).toEqual([
        { speaker: 'owner', text: 'トマトに毎朝水をやる', client: 'jarvis', conversation: 'c1' },
        { speaker: 'assistant', text: 'echo: トマトに毎朝水をやる', client: 'jarvis', conversation: 'c1' },
      ]);
    } finally {
      await conversations.close();
      store.close();
    }
  });
});
