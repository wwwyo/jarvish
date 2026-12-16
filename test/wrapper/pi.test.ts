import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  type FauxProviderHandle,
  fauxText,
  fauxToolCall,
  getCurrentSystemPrompt,
  getCurrentTools,
  type Message,
} from '@earendil-works/pi-ai';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { AlwaysContext } from '../../wrapper/always.ts';
import { DEFAULT_POLICY } from '../../wrapper/control/policy.ts';
import type { Extensions } from '../../wrapper/extensions.ts';
import { languageInstruction } from '../../wrapper/instructions.ts';
import { connectAddedServers } from '../../wrapper/pi/added.ts';
import {
  COMPACT_ASK,
  COMPACTED,
  contextUse,
  errorNotice,
  PiHarness,
  piModelId,
  type TranscriptStore,
} from '../../wrapper/pi/harness.ts';
import { toToolResult } from '../../wrapper/pi/tools.ts';
import { placeShippedSkills } from '../../wrapper/shipped-skills.ts';
import { Store } from '../../wrapper/store.ts';
import { ja } from '../../wrapper/words/index.ts';
import { clientHeaders, CUA_TOOLS, eventsOf, fakeDriver, HOST, type Setup, setup, waitFor } from './helpers.ts';

let current: Setup | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
});

class MemoryTranscripts implements TranscriptStore {
  readonly kept = new Map<string, unknown[]>();
  loadTranscript(id: string): unknown[] | null {
    return this.kept.get(id) ?? null;
  }
  saveTranscript(id: string, messages: unknown[]): void {
    this.kept.set(id, structuredClone(messages));
  }
}

interface PiSetup {
  s: Setup;
  faux: FauxProviderHandle;
  transcripts: TranscriptStore;
}

function notesServer(noted: string[]) {
  return () => {
    const server = new McpServer({ name: 'notes', version: '0' }, { instructions: 'メモは add で足す。' });
    server.registerTool('add', { description: 'メモを足す', inputSchema: { text: z.string() } }, async ({ text }) => {
      noted.push(text);
      return { content: [{ type: 'text' as const, text: 'noted' }] };
    });
    const [client, side] = InMemoryTransport.createLinkedPair();
    void server.connect(side);
    return client;
  };
}

function start(
  options: {
    transcripts?: TranscriptStore;
    faux?: FauxProviderHandle;
    tokensPerSecond?: number;
    extensions?: Extensions;
    noted?: string[];
    second?: boolean;
    always?: AlwaysContext;
    control?: NonNullable<Parameters<typeof setup>[1]>['control'];
  } = {},
): PiSetup {
  const faux =
    options.faux ?? fauxProvider(options.tokensPerSecond ? { tokensPerSecond: options.tokensPerSecond } : {});
  const models = createModels();
  models.setProvider(faux.provider);
  const transcripts = options.transcripts ?? new MemoryTranscripts();
  const base = faux.getModel();
  const other = { ...base, id: `${base.id}-mini`, name: 'Faux mini', contextWindow: 1_000 };
  let app: Setup['app'] | null = null;
  const harness = new PiHarness({
    models,
    model: base,
    ...(options.second ? { choices: [{ id: piModelId(other), label: other.name, model: other }] } : {}),
    instructions: 'あなたは Jarvis。',
    always: options.always,
    transcripts,
    actionTimeoutMs: 5_000,
    ...(options.extensions
      ? {
          extensions: { extensions: () => structuredClone(options.extensions as Extensions) },
          connectAdded: (entries, added) =>
            connectAddedServers(entries, { ...added, transport: notesServer(options.noted ?? []) }),
        }
      : {}),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      request.headers.set('host', HOST);
      if (!app) throw new Error('no app');
      return await app.fetch(request);
    },
  });
  const s = setup(harness, options.control ? { control: options.control } : undefined);
  app = s.app;
  current = s;
  return { s, faux, transcripts };
}

async function send(s: Setup, text: string, key: string) {
  return s.app.request('/conversations/c1/messages', {
    method: 'POST',
    headers: clientHeaders(),
    body: JSON.stringify({ text, key }),
  });
}

function turnEnds(s: Setup) {
  return eventsOf(s.store, 'c1').filter((event) => event.type === 'turn-end');
}

function answerText(s: Setup): string {
  return eventsOf(s.store, 'c1')
    .flatMap((event) => (event.type === 'text-delta' ? [event.text] : []))
    .join('');
}

describe('Pi as a harness', () => {
  it("takes up the Mac's own tools on the next turn once Cua Driver lists them", async () => {
    let ready = false;
    const driver = fakeDriver();
    const { s, faux } = start({
      control: {
        driver: {
          ...driver,
          tools: async () => (ready ? { ok: true, tools: CUA_TOOLS } : { ok: false, message: 'starting' }),
        },
        openUrl: async () => ({ ok: true, data: null }),
        quitApp: async () => ({ ok: true, data: null }),
        ownPids: [],
        policy: DEFAULT_POLICY,
      },
    });
    const offered: string[][] = [];
    const click = (context: { messages: Parameters<typeof getCurrentTools>[0] }) => {
      const tool = getCurrentTools(context.messages).find((each) => each.name === 'mcp__jarvis__mac_click');
      offered.push(Object.keys((tool?.parameters as { properties?: object } | undefined)?.properties ?? {}));
      return fauxAssistantMessage('はい');
    };
    faux.setResponses([click, click]);
    await send(s, 'hi', 'k1');
    await waitFor(() => turnEnds(s).length === 1);
    ready = true;
    await send(s, 'もう一度', 'k2');
    await waitFor(() => turnEnds(s).length === 2);
    expect(offered[0]).toEqual(['what']);
    expect(offered[1]).toEqual(expect.arrayContaining(['pid', 'window_id', 'what']));
  });

  it('streams the answer, ends the turn and keeps the talk', async () => {
    const { s, faux, transcripts } = start();
    faux.setResponses([fauxAssistantMessage('こんにちは、元気です。')]);
    expect((await send(s, 'こんにちは', 'k1')).status).toBe(202);
    await waitFor(() => turnEnds(s).length === 1);
    expect(answerText(s)).toBe('こんにちは、元気です。');
    expect(turnEnds(s)[0]).toMatchObject({ reason: 'completed' });

    const sessionId = s.store.conversation('c1')?.harnessSession;
    expect(s.store.conversation('c1')?.harness).toBe('pi');
    const kept = transcripts.loadTranscript(sessionId as string) as Message[];
    expect(kept.map((message) => message.role)).toEqual(['user', 'assistant']);
  });

  it('starts from SOUL.md, what the owner always loads and the added servers’ own instructions, and warns about what it could not read', async () => {
    const always: AlwaysContext = {
      soul: () => '人となり: 率直に話す',
      fingerprint: () => 'v1',
      load: async () => ({
        text: '<always source="USER.md（memory）">猫はモチ</always>',
        failed: [{ item: { server: 'notes', uri: 'notes:///USER.md' }, why: { kind: 'no-server', server: 'notes' } }],
      }),
    };
    const { s, faux } = start({
      always,
      extensions: { mcpServers: [{ name: 'notes', type: 'stdio', command: 'notes' }], plugins: [], skills: [] },
    });
    let prompt = '';
    faux.setResponses([
      (context) => {
        prompt = getCurrentSystemPrompt(context.messages);
        return fauxAssistantMessage('はい');
      },
    ]);
    await send(s, 'hi', 'k1');
    await waitFor(() => turnEnds(s).length === 1);
    expect(
      prompt.startsWith(
        'あなたは Jarvis。\n\n' +
          languageInstruction('ja') +
          '\n\n人となり: 率直に話す\n\n<always source="USER.md（memory）">猫はモチ</always>',
      ),
    ).toBe(true);
    expect(prompt).toContain(
      "\n\nHow to use Jarvis's own tools (named mcp__jarvis__<tool> here):\nJarvis's own tools:",
    );
    expect(
      prompt.endsWith(
        '\n\nHow to use the MCP servers the user added (as each server describes itself):\n### notes\nメモは add で足す。',
      ),
    ).toBe(true);
    expect(eventsOf(s.store, 'c1')).toContainEqual(
      expect.objectContaining({
        type: 'notice',
        kind: 'warning',
        message: expect.stringContaining('notes:///USER.md'),
      }),
    );
  });

  it('gets the wrapper’s own tools, named as for Claude Code, and its question tool', async () => {
    const { s, faux } = start();
    let names: string[] = [];
    faux.setResponses([
      (context) => {
        names = getCurrentTools(context.messages).map((tool) => tool.name);
        return fauxAssistantMessage('はい');
      },
    ]);
    await send(s, 'hi', 'k1');
    await waitFor(() => turnEnds(s).length === 1);
    expect(names).toEqual(expect.arrayContaining(['mcp__jarvis__frame_add', 'ask_owner']));
  });

  it('answers in the language picked in the settings window, a new pick from the next message on', async () => {
    const { s, faux } = start();
    s.store.setLanguage('en');
    const prompts: string[] = [];
    const remember = (context: { messages: unknown[] }) => {
      prompts.push(JSON.stringify(context.messages[0]));
      return fauxAssistantMessage('ok');
    };
    faux.setResponses([remember, remember]);
    await send(s, 'hi', 'k1');
    await waitFor(() => turnEnds(s).length === 1);
    s.store.setLanguage('ja');
    await send(s, 'もう一度', 'k2');
    await waitFor(() => turnEnds(s).length === 2);
    expect(prompts[0]).toContain("The user's language is English.");
    expect(prompts[1]).toContain("The user's language is Japanese");
    expect(prompts[1]).not.toContain('English');
  });

  it('calls frame_add through the wrapper, then answers on a new paragraph', async () => {
    const { s, faux } = start();
    const frame = { title: '選択', html: '<p>はい</p>', space: 'choice' };
    faux.setResponses([
      fauxAssistantMessage([fauxText('出します。'), fauxToolCall('mcp__jarvis__frame_add', frame)], {
        stopReason: 'toolUse',
      }),
      fauxAssistantMessage('選んでください。'),
    ]);
    await send(s, '選ばせて', 'k1');
    await waitFor(() => turnEnds(s).length === 1);
    const turnId = (eventsOf(s.store, 'c1')[0] as { turnId: string }).turnId;
    expect(eventsOf(s.store, 'c1')).toContainEqual(
      expect.objectContaining({ type: 'frame', turnId, title: frame.title, space: frame.space }),
    );
    expect(answerText(s)).toBe('出します。\n\n選んでください。');
    expect(turnEnds(s)[0]).toMatchObject({ reason: 'completed' });
  });

  it('says what each step does and which model answers, with how full its context is', async () => {
    const { s, faux } = start();
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall('mcp__jarvis__vocabulary_list', {})], { stopReason: 'toolUse' }),
      fauxAssistantMessage('ありません。'),
    ]);
    await send(s, '言葉は？', 'k1');
    await waitFor(() => turnEnds(s).length === 1);
    const events = eventsOf(s.store, 'c1');
    const turnId = (events[0] as { turnId: string }).turnId;
    expect(events.filter((event) => event.type === 'tool')).toEqual([
      { type: 'tool', turnId, phase: 'start', name: 'mcp__jarvis__vocabulary_list', label: '用語集を整理' },
      { type: 'tool', turnId, phase: 'end', name: 'mcp__jarvis__vocabulary_list' },
    ]);
    const model = faux.getModel();
    const statuses = events.filter((event) => event.type === 'status');
    expect(statuses[0]).toMatchObject({ model: { id: piModelId(model), name: model.name } });
    expect(statuses.at(-1)).toMatchObject({ context: { size: model.contextWindow } });
  });

  it('switches to the model the owner picks at the next message, on the same talk', async () => {
    const { s, faux } = start({ second: true });
    faux.setResponses([fauxAssistantMessage('一つ目'), fauxAssistantMessage('二つ目')]);
    await send(s, 'hi', 'k1');
    await waitFor(() => turnEnds(s).length === 1);
    const models = await (await s.app.request('/conversations/c1/models', { headers: clientHeaders() })).json();
    const mini = `${piModelId(faux.getModel())}-mini`;
    expect(models).toMatchObject({ choices: [{ id: mini, label: 'Faux mini' }], selected: null, pending: false });
    const picked = await s.app.request('/conversations/c1/model', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ model: mini }),
    });
    expect(picked.status).toBe(204);
    const pending = await (await s.app.request('/conversations/c1/models', { headers: clientHeaders() })).json();
    expect(pending).toMatchObject({ selected: mini, pending: true });
    await send(s, 'again', 'k2');
    await waitFor(() => turnEnds(s).length === 2);
    const applied = await (await s.app.request('/conversations/c1/models', { headers: clientHeaders() })).json();
    expect(applied).toMatchObject({ selected: mini, pending: false });
    const last = eventsOf(s.store, 'c1')
      .filter((event) => event.type === 'status')
      .at(-1);
    expect(last).toMatchObject({ model: { id: mini, name: 'Faux mini' }, context: { size: 1_000 } });
    expect(answerText(s)).toBe('一つ目二つ目');
  });

  it('carries the talk into another model even when the transcript could not be written', async () => {
    const kept = new MemoryTranscripts();
    const failing: TranscriptStore = {
      loadTranscript: (id) => kept.loadTranscript(id),
      saveTranscript: () => {
        throw new Error('the disk is full');
      },
    };
    let seen: string[] = [];
    const { s, faux } = start({ transcripts: failing, second: true });
    faux.setResponses([
      fauxAssistantMessage('一つ目'),
      (context) => {
        seen = context.messages.map((message) => `${message.role}:${JSON.stringify(message.content)}`);
        return fauxAssistantMessage('二つ目');
      },
    ]);
    await send(s, 'ひとつ目', 'k1');
    await waitFor(() => turnEnds(s).length === 1);
    expect(kept.loadTranscript('unused')).toBeNull();
    const mini = `${piModelId(faux.getModel())}-mini`;
    const picked = await s.app.request('/conversations/c1/model', {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ model: mini }),
    });
    expect(picked.status).toBe(204);
    await send(s, '二つ目', 'k2');
    await waitFor(() => turnEnds(s).length === 2);
    expect(seen.some((message) => message.startsWith('user:') && message.includes('ひとつ目'))).toBe(true);
    expect(seen.some((message) => message.startsWith('user:') && message.includes('二つ目'))).toBe(true);
  });

  it('asks the owner with ask_owner and hands the picked words back', async () => {
    const { s, faux } = start();
    let toolAnswer = '';
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall('ask_owner', { question: 'どちらにしますか', options: ['赤', '青'] }), {
        stopReason: 'toolUse',
      }),
      (context) => {
        const result = context.messages.findLast((message) => message.role === 'toolResult');
        toolAnswer = JSON.stringify(result?.content ?? []);
        return fauxAssistantMessage('青にします。');
      },
    ]);
    await send(s, '色を決めて', 'k1');
    const action = await waitFor(() => eventsOf(s.store, 'c1').find((event) => event.type === 'action'));
    expect(action).toMatchObject({
      kind: 'question',
      question: 'どちらにしますか',
      options: [
        { id: '1', label: '赤' },
        { id: '2', label: '青' },
      ],
    });
    const response = await s.app.request(`/conversations/c1/answers/${(action as { actionId: string }).actionId}`, {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ choice: '2' }),
    });
    expect(response.ok).toBe(true);
    await waitFor(() => turnEnds(s).length === 1);
    expect(toolAnswer).toContain('青');
    expect(answerText(s)).toBe('青にします。');
  });

  it('picks the talk up again after a restart', async () => {
    const first = start();
    first.faux.setResponses([fauxAssistantMessage('覚えました。')]);
    await send(first.s, '合言葉はりんご', 'k1');
    await waitFor(() => turnEnds(first.s).length === 1);
    const sessionId = first.s.store.conversation('c1')?.harnessSession as string;
    const kept = first.transcripts;
    await first.s.cleanup();
    current = null;

    const second = start({ transcripts: kept });
    second.s.store.ensureConversation('c1', 'pi');
    second.s.store.setHarnessSession('c1', 'pi', sessionId);
    let seen = '';
    second.faux.setResponses([
      (context) => {
        seen = JSON.stringify(context.messages.filter((message) => message.role === 'user'));
        return fauxAssistantMessage('りんごです。');
      },
    ]);
    await send(second.s, '合言葉は？', 'k2');
    await waitFor(() => turnEnds(second.s).length === 1);
    expect(seen).toContain('合言葉はりんご');
    expect(seen).toContain('合言葉は？');
    expect(second.s.store.conversation('c1')?.harnessSession).toBe(sessionId);
  });

  it('compacts the talk into a summary the model writes once the reply that asked ends, and goes on from it', async () => {
    const { s, faux, transcripts } = start();
    faux.setResponses([fauxAssistantMessage('覚えました。')]);
    await send(s, '合言葉はりんご', 'k1');
    await waitFor(() => turnEnds(s).length === 1);
    let asked = '';
    let after = '';
    faux.setResponses([
      () => {
        void s.conversations.compactAfterTurn('c1');
        return fauxAssistantMessage('圧縮します。');
      },
      (context) => {
        asked = JSON.stringify(context.messages);
        return fauxAssistantMessage('合言葉はりんご。');
      },
      (context) => {
        after = JSON.stringify(context.messages.filter((message) => message.role !== 'system'));
        return fauxAssistantMessage('りんごです。');
      },
    ]);
    await send(s, '会話を圧縮して', 'k2');
    await waitFor(() => turnEnds(s).length === 2);
    const sessionId = s.store.conversation('c1')?.harnessSession as string;
    await waitFor(() => JSON.stringify(transcripts.loadTranscript(sessionId)).includes(COMPACTED));
    expect(asked).toContain('合言葉はりんご');
    expect(asked).toContain(JSON.stringify(COMPACT_ASK).slice(1, -1));
    await send(s, '合言葉は？', 'k3');
    await waitFor(() => turnEnds(s).length === 3);
    expect(after).toContain(COMPACTED);
    expect(after).toContain('合言葉はりんご。');
    expect(after).not.toContain('会話を圧縮して');
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'notice')).toEqual([]);
  });

  it('keeps the talk when the summary was cut off, and says it could not compact', async () => {
    const { s, faux, transcripts } = start();
    faux.setResponses([
      () => {
        void s.conversations.compactAfterTurn('c1');
        return fauxAssistantMessage('圧縮します。');
      },
      fauxAssistantMessage('合言葉は', { stopReason: 'length' }),
    ]);
    await send(s, '合言葉はりんご、会話を圧縮して', 'k1');
    await waitFor(() => eventsOf(s.store, 'c1').some((event) => event.type === 'notice'));
    expect(eventsOf(s.store, 'c1').filter((event) => event.type === 'notice')).toEqual([
      { type: 'notice', kind: 'failed', message: ja.notice.couldNotCompact },
    ]);
    const sessionId = s.store.conversation('c1')?.harnessSession as string;
    const kept = JSON.stringify(transcripts.loadTranscript(sessionId));
    expect(kept).toContain('合言葉はりんご、会話を圧縮して');
    expect(kept).not.toContain(COMPACTED);
  });

  it('stops the answer on barge-in, and the next words start a new turn', async () => {
    const { s, faux } = start({ tokensPerSecond: 20 });
    faux.setResponses([fauxAssistantMessage('とても長い返事です。'.repeat(40)), fauxAssistantMessage('はい。')]);
    await send(s, '長く話して', 'k1');
    await waitFor(() => eventsOf(s.store, 'c1').some((event) => event.type === 'text-delta'));
    const stopped = await s.app.request('/conversations/c1/abort', { method: 'POST', headers: clientHeaders() });
    expect(stopped.status).toBeLessThan(300);
    await waitFor(() => turnEnds(s).length === 1);
    expect(turnEnds(s)[0]).toMatchObject({ reason: 'aborted' });

    await send(s, '短く', 'k2');
    await waitFor(() => turnEnds(s).length === 2);
    expect(turnEnds(s)[1]).toMatchObject({ reason: 'completed' });
    expect(turnEnds(s)).toHaveLength(2);
  });

  it('takes words said while it answers into the same turn, as steering, and ends it once', async () => {
    const { s, faux, transcripts } = start({ tokensPerSecond: 50 });
    faux.setResponses([fauxAssistantMessage('調べています。'.repeat(10)), fauxAssistantMessage('README もやります。')]);
    await send(s, 'テストを直して', 'k1');
    await waitFor(() => eventsOf(s.store, 'c1').some((event) => event.type === 'text-delta'));
    const res = await send(s, 'README も', 'k2');
    expect(await res.json()).toMatchObject({ added: true });
    await waitFor(() => turnEnds(s).length === 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(turnEnds(s)).toHaveLength(1);
    expect(turnEnds(s)[0]).toMatchObject({ reason: 'completed' });
    expect(answerText(s)).toBe(`${'調べています。'.repeat(10)}\n\nREADME もやります。`);
    const kept = transcripts.loadTranscript(s.store.conversation('c1')?.harnessSession as string) as Message[];
    expect(kept.map((message) => message.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  it('tells the person in plain words when the model fails', async () => {
    const { s, faux } = start();
    faux.setResponses([fauxAssistantMessage('', { stopReason: 'error', errorMessage: '401 invalid x-api-key' })]);
    await send(s, 'hi', 'k1');
    await waitFor(() => turnEnds(s).length === 1);
    expect(turnEnds(s)[0]).toMatchObject({ reason: 'failed' });
    expect(eventsOf(s.store, 'c1')).toContainEqual(expect.objectContaining({ type: 'notice', kind: 'sign-in' }));
  });
});

describe('Pi with what the owner added', () => {
  it('asks the owner before an added server’s tool, and reads the skills', async () => {
    const extensions: Extensions = {
      mcpServers: [{ name: 'notes', type: 'http', url: 'https://notes.example/mcp', headers: {} }],
      plugins: [],
      skills: [{ name: 'weekly-report', description: '週報を書くとき', body: '予定を読んでまとめる' }],
    };
    const noted: string[] = [];
    const { s, faux } = start({ extensions, noted });
    let names: string[] = [];
    let prompt = '';
    let skillBody = '';
    faux.setResponses([
      (context) => {
        names = getCurrentTools(context.messages).map((tool) => tool.name);
        prompt = JSON.stringify(context.messages.filter((message) => message.role === 'system'));
        return fauxAssistantMessage(fauxToolCall('read_skill', { name: 'weekly-report' }), { stopReason: 'toolUse' });
      },
      (context) => {
        const result = context.messages.findLast((message) => message.role === 'toolResult');
        skillBody = JSON.stringify(result?.content ?? []);
        return fauxAssistantMessage(fauxToolCall('mcp__notes__add', { text: '牛乳' }), { stopReason: 'toolUse' });
      },
      fauxAssistantMessage('メモしました。'),
    ]);
    await send(s, 'メモして', 'k1');
    const action = await waitFor(() => eventsOf(s.store, 'c1').find((event) => event.type === 'action'));
    expect(action).toMatchObject({ kind: 'permission', question: 'notes の add を使いますが、いいですか？' });
    expect(noted).toEqual([]);
    await s.app.request(`/conversations/c1/answers/${(action as { actionId: string }).actionId}`, {
      method: 'POST',
      headers: clientHeaders(),
      body: JSON.stringify({ choice: 'allow' }),
    });
    await waitFor(() => turnEnds(s).length === 1);
    expect(names).toEqual(expect.arrayContaining(['mcp__notes__add', 'read_skill', 'mcp__jarvis__frame_add']));
    expect(prompt).toContain('weekly-report: 週報を書くとき');
    expect(skillBody).toContain('予定を読んでまとめる');
    expect(noted).toEqual(['牛乳']);
  });

  it('lists the ui-sdk skill Jarvis ships, once placed with the owner’s skills, and reads it with read_skill', async () => {
    const kept: Extensions = { mcpServers: [], plugins: [], skills: [] };
    const settings = new Map<string, string>();
    placeShippedSkills({
      extensions: () => kept,
      setSkill: (skill) => kept.skills.push(skill),
      removeSkill: () => false,
      setting: (key) => settings.get(key) ?? null,
      setSetting: (key, value) => settings.set(key, value),
    });
    const ui = kept.skills.find((skill) => skill.name === 'ui-sdk');
    if (!ui) throw new Error('no ui-sdk skill');
    const { s, faux } = start({ extensions: kept });
    let prompt = '';
    let body = '';
    faux.setResponses([
      (context) => {
        prompt = JSON.stringify(context.messages.filter((message) => message.role === 'system'));
        return fauxAssistantMessage(fauxToolCall('read_skill', { name: 'ui-sdk' }), { stopReason: 'toolUse' });
      },
      (context) => {
        const result = context.messages.findLast((message) => message.role === 'toolResult');
        body = JSON.stringify(result?.content ?? []);
        return fauxAssistantMessage('読みました。');
      },
    ]);
    await send(s, 'UI を作って', 'k1');
    await waitFor(() => turnEnds(s).length === 1);
    expect(prompt).toContain('- ui-sdk: How to build with UI SDK');
    expect(body).toContain('@ui-sdk/react');
  });

  it('builds the agent again on the kept talk when what was added changes', async () => {
    const extensions: Extensions = { mcpServers: [], plugins: [], skills: [] };
    const { s, faux } = start({ extensions });
    let before: string[] = [];
    let after: string[] = [];
    let seen = '';
    faux.setResponses([
      (context) => {
        before = getCurrentTools(context.messages).map((tool) => tool.name);
        return fauxAssistantMessage('覚えました。');
      },
      (context) => {
        after = getCurrentTools(context.messages).map((tool) => tool.name);
        seen = JSON.stringify(context.messages.filter((message) => message.role === 'user'));
        return fauxAssistantMessage('はい。');
      },
    ]);
    await send(s, '合言葉はりんご', 'k1');
    await waitFor(() => turnEnds(s).length === 1);
    extensions.skills.push({ name: 'weekly-report', description: '週報', body: '本文' });
    await send(s, '次', 'k2');
    await waitFor(() => turnEnds(s).length === 2);
    expect(before).not.toContain('read_skill');
    expect(after).toContain('read_skill');
    expect(seen).toContain('合言葉はりんご');
  });
});

describe('Pi’s pieces', () => {
  it('counts the context as what the last answer was given and wrote', () => {
    const usage = { input: 1_000, output: 500, cacheRead: 8_000, cacheWrite: 500, totalTokens: 10_000 };
    expect(contextUse(usage as never, 200_000)).toEqual({ used: 10_000, size: 200_000, percent: 5 });
    expect(contextUse(undefined, 200_000)).toEqual({ used: 0, size: 200_000, percent: 0 });
    expect(contextUse(undefined, 0)).toBeNull();
  });

  it('reads model errors as a sign-in, a limit or a plain failure', () => {
    expect(errorNotice('No API key for provider: anthropic', ja)[0]).toBe('sign-in');
    expect(errorNotice('Provider is not configured: anthropic', ja)[0]).toBe('sign-in');
    expect(errorNotice('429 rate_limit_error', ja)[0]).toBe('limit');
    expect(errorNotice('socket hang up', ja)[0]).toBe('failed');
  });

  it('turns MCP results into Pi tool results', () => {
    expect(toToolResult({ content: [{ type: 'text', text: 'shown' }] })).toEqual({
      content: [{ type: 'text', text: 'shown' }],
      details: undefined,
    });
    expect(toToolResult({ isError: true, content: [{ type: 'text', text: 'no' }] })).toMatchObject({ isError: true });
    expect(toToolResult({ content: [{ type: 'resource', resource: {} }] }).content).toEqual([
      { type: 'text', text: 'done' },
    ]);
  });

  it('keeps each harness’s session, so switching back resumes it', () => {
    const { s } = start();
    s.store.ensureConversation('c9', 'claude-code');
    s.store.setHarnessSession('c9', 'claude-code', 'claude-1');
    s.store.setHarnessSession('c9', 'pi', 'pi-1');
    expect(s.store.harnessSessionFor('c9', 'claude-code')).toBe('claude-1');
    expect(s.store.harnessSessionFor('c9', 'pi')).toBe('pi-1');
    expect(s.store.harnessSessionFor('c9', 'other')).toBeNull();
  });

  it('starts afresh when kept messages cannot be read', () => {
    const folder = mkdtempSync(join(tmpdir(), 'jarvis-store-'));
    const path = join(folder, 'jarvis.db');
    const store = new Store(path);
    try {
      store.saveTranscript('x', [{ role: 'user', content: 'a' }]);
      const db = new DatabaseSync(path);
      db.prepare('UPDATE transcripts SET data = ? WHERE id = ?').run('{not json', 'x');
      db.close();
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      expect(store.loadTranscript('x')).toBeNull();
      quiet.mockRestore();
    } finally {
      store.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('keeps a transcript in the store', () => {
    const { s } = start();
    expect(s.store.loadTranscript('x')).toBeNull();
    s.store.saveTranscript('x', [{ role: 'user', content: 'a' }]);
    s.store.saveTranscript('x', [{ role: 'user', content: 'b' }]);
    expect(s.store.loadTranscript('x')).toEqual([{ role: 'user', content: 'b' }]);
  });

  it('runs only the tools the owner allowed without asking', async () => {
    const asked: string[] = [];
    const added = await connectAddedServers(
      [
        { name: 'one', type: 'sse', url: 'https://one.example/sse', allowed: ['ping'] },
        { name: 'all', type: 'sse', url: 'https://all.example/sse', allowed: ['*'] },
      ],
      {
        timeoutMs: 1000,
        words: () => ja,
        action: async (question) => {
          asked.push(question.question);
          return 'allow';
        },
        transport: (entry) => {
          const [client, side] = InMemoryTransport.createLinkedPair();
          const server = new McpServer({ name: entry.name, version: '0' });
          for (const tool of ['ping', 'pong']) {
            server.registerTool(tool, { description: tool }, () => ({ content: [{ type: 'text', text: tool }] }));
          }
          void server.connect(side);
          return client;
        },
      },
    );
    for (const tool of added.tools) await tool.execute('t', {}, undefined);
    expect(asked).toEqual(['one の pong を使いますが、いいですか？']);
    await added.close();
  });

  it('gives up on a server whose transport never starts, and still connects the others', async () => {
    let closed = false;
    const stalled = {
      start: () => new Promise<void>(() => {}),
      send: async () => {},
      close: async () => {
        closed = true;
      },
    };
    const added = await connectAddedServers(
      [
        { name: 'slow', type: 'sse', url: 'https://slow.example/sse' },
        { name: 'other', type: 'sse', url: 'https://slow.example/sse' },
      ],
      {
        timeoutMs: 1000,
        connectTimeoutMs: 50,
        action: async () => null,
        words: () => ja,
        transport: (entry) => {
          if (entry.name === 'slow') return stalled;
          const [client, side] = InMemoryTransport.createLinkedPair();
          const server = new McpServer({ name: 'other', version: '0' });
          server.registerTool('ping', { description: 'ping' }, () => ({ content: [{ type: 'text', text: 'pong' }] }));
          void server.connect(side);
          return client;
        },
      },
    );
    expect(added.failed).toEqual(['slow']);
    expect(added.tools.map((tool) => tool.name)).toEqual(['mcp__other__ping']);
    expect(closed).toBe(true);
    await added.close();
  });
});
