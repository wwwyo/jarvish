import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it } from 'vitest';

import type { EvalRun, EvalSet } from '../../src/transcription-eval.ts';
import { DebugSettings } from '../../wrapper/debug.ts';
import {
  claudeHistoryFile,
  claudePrompts,
  collectSet,
  EvalFolder,
  evalRoutes,
  pickSentences,
  registerTranscriptionTool,
  sentencesOf,
  speakable,
} from '../../wrapper/transcription-eval.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-eval-'));
  dirs.push(dir);
  return dir;
}

class MemoryStore {
  readonly values = new Map<string, string>();
  setting(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setSetting(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const set: EvalSet = {
  id: '2026-12-05T04-05-12-345Z',
  language: 'ja',
  source: 'jarvis',
  createdAt: '2026-12-05T04:05:12.345Z',
  sentences: ['風土記の予算を見せて', '明日の天気はどうかな'],
};

const run: EvalRun = {
  id: '2026-12-05T05-00-00-000Z',
  at: '2026-12-05T05:00:00.000Z',
  hint: '風土記=ふどき',
  results: [
    {
      model: 'haas-ja-v1.0',
      name: 'Haas',
      vocabulary: false,
      items: [
        { index: 0, text: 'ふどきの予算を見せて', ms: 100 },
        { index: 1, error: 'failed' },
      ],
    },
    {
      model: 'haas-ja-v1.0',
      name: 'Haas',
      vocabulary: true,
      items: [{ index: 0, text: 'ふどきの予算を見せて。', ms: 120 }],
    },
  ],
};

describe('picking sentences', () => {
  it('keeps plain talk in the language, not code, paths, links or pastes', () => {
    expect(sentencesOf('今日は寒いね。明日はどう？\nOK')).toEqual(['今日は寒いね。', '明日はどう？', 'OK']);
    expect(sentencesOf('Open the notes. It costs 3.5 dollars.')).toEqual(['Open the notes.', 'It costs 3.5 dollars.']);
    expect(speakable('風土記の予算を見せてほしい', 'ja')).toBe(true);
    expect(speakable('src/app.ts を直して', 'ja')).toBe(false);
    expect(speakable('https://example.com を開いて', 'ja')).toBe(false);
    expect(speakable('`bun run test` を回して', 'ja')).toBe(false);
    expect(speakable('短い', 'ja')).toBe(false);
    expect(speakable('Can you show me the budget for tomorrow', 'en')).toBe(true);
    expect(speakable('予算を見せてほしいです', 'en')).toBe(false);
  });

  it('takes the newest first, each once, up to the count', () => {
    const messages = [
      '風土記の予算を見せて。風土記の予算を見せて！',
      '明日の天気はどうかな',
      '今日のタスクを教えてほしい',
    ];
    expect(pickSentences(messages, 'ja', 2)).toEqual(['風土記の予算を見せて。', '明日の天気はどうかな']);
  });

  it("reads Claude Code's prompts newest first, past lines it cannot read", () => {
    const dir = tempDir();
    const file = join(dir, 'history.jsonl');
    writeFileSync(file, ['{"display":"一つ目"}', 'not json', '{"display":"二つ目"}', '{"other":1}', ''].join('\n'));
    expect(claudePrompts(file, 10)).toEqual(['二つ目', '一つ目']);
    expect(claudePrompts(file, 1)).toEqual(['二つ目']);
    expect(claudePrompts(join(dir, 'none'), 10)).toEqual([]);
    expect(claudeHistoryFile({ CLAUDE_CONFIG_DIR: '/c' })).toBe(join('/c', 'history.jsonl'));
  });

  it('makes a set from either source, or none when nothing fits', () => {
    const sources = { jarvis: () => ['風土記の予算を見せてほしい'], claudeHistory: '/nowhere/history.jsonl' };
    const made = collectSet(sources, 'jarvis', 'ja', 20, new Date('2026-12-05T04:05:12.345Z'));
    expect(made).toEqual({ ...set, sentences: ['風土記の予算を見せてほしい'] });
    expect(collectSet(sources, 'claude-code', 'ja', 20)).toBeNull();
  });
});

describe('the eval folder', () => {
  it('keeps sets owner-only and scores their runs, best first', () => {
    const folder = new EvalFolder(tempDir());
    folder.make(set);
    expect(statSync(join(folder.dir, set.id, 'set.json')).mode & 0o777).toBe(0o600);
    writeFileSync(join(folder.dir, set.id, '000.wav'), '');
    mkdirSync(join(folder.dir, set.id, 'runs'));
    writeFileSync(join(folder.dir, set.id, 'runs', `${run.id}.json`), JSON.stringify(run));
    writeFileSync(join(folder.dir, set.id, 'runs', 'broken.json'), '{');

    expect(folder.sets()).toEqual([
      { id: set.id, language: 'ja', source: 'jarvis', createdAt: set.createdAt, count: 2, recorded: 1 },
    ]);
    const view = folder.view(set.id);
    expect(view?.recorded).toEqual([0]);
    expect(view?.runs).toHaveLength(1);
    const [best, worst] = view?.runs[0]?.results ?? [];
    // The vocabulary turns ふどき into 風土記: no edits left.
    expect(best).toMatchObject({ vocabulary: true, rate: 0, failed: 0 });
    expect(worst).toMatchObject({ vocabulary: false, failed: 1 });
    // The sentence it could not transcribe counts as all ten characters deleted.
    expect(worst?.rate).toBeCloseTo((3 + 10) / (10 + 10));
    expect(folder.view('../x')).toBeNull();
  });

  it('never puts a new set over one with the same id', () => {
    const folder = new EvalFolder(tempDir());
    expect(folder.make(set).id).toBe(set.id);
    const second = folder.make({ ...set, sentences: ['別の文です'] });
    expect(second.id).toBe(`${set.id}-1`);
    expect(folder.set(set.id)?.sentences).toEqual(set.sentences);
    expect(folder.set(second.id)?.sentences).toEqual(['別の文です']);
  });

  it('serves the settings window only while debug mode is on', async () => {
    const settings = new DebugSettings(new MemoryStore());
    const folder = new EvalFolder(tempDir());
    const app = evalRoutes({
      settings,
      folder,
      sources: { jarvis: () => ['風土記の予算を見せてほしい'], claudeHistory: '/nowhere' },
      language: () => 'ja',
    });
    expect((await app.request('/sets')).status).toBe(409);
    settings.setOn(true);
    expect(await (await app.request('/sets')).json()).toEqual({ sets: [] });
    const made = await app.request('/sets', { method: 'POST', body: '{"source":"jarvis"}' });
    expect(made.status).toBe(201);
    const view = (await made.json()) as { set: EvalSet };
    expect(view.set.sentences).toEqual(['風土記の予算を見せてほしい']);
    expect((await app.request(`/sets/${view.set.id}`)).status).toBe(200);
    expect((await app.request('/sets', { method: 'POST', body: '{"source":"claude-code"}' })).status).toBe(404);
    expect((await app.request('/sets', { method: 'POST', body: '{"source":"x"}' })).status).toBe(400);
    expect((await app.request('/sets/nope')).status).toBe(404);
  });

  it('tells Jarvis the scores, numbers only', async () => {
    const folder = new EvalFolder(tempDir());
    const server = new McpServer({ name: 'jarvis', version: '0' });
    registerTranscriptionTool(server, folder);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'test', version: '0' });
    await client.connect(clientSide);
    const text = async () => {
      const result = await client.callTool({ name: 'debug_transcription', arguments: {} });
      return ((result.content as { text: string }[])[0]?.text ?? '') as string;
    };

    expect(await text()).toContain('There is no test yet');
    folder.make(set);
    mkdirSync(join(folder.dir, set.id, 'runs'));
    writeFileSync(join(folder.dir, set.id, 'runs', `${run.id}.json`), JSON.stringify(run));
    const scores = await text();
    expect(scores).toContain('CER 0.0 %');
    expect(scores).toContain('1 not transcribed');
    expect(scores).not.toContain('風土記');
  });
});
