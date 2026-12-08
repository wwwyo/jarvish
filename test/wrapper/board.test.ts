import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { BoardEventView, ClaimedTask, Me, MessageView } from '@vercel/board';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ALLOW, DENY } from '../../wrapper/answers.ts';
import {
  BOARD_OPERATION_NAMES,
  BOARD_OPERATIONS,
  HELD_TASK_TOOL,
  SDK_ELSEWHERE,
} from '../../wrapper/board-operations.ts';
import { QUIET_AFTER_REACTING, registerBoardTools } from '../../wrapper/board-tools.ts';
import {
  asTheOwner,
  type BoardApi,
  BoardLink,
  boardRoutes,
  forJarvis,
  linkedTeam,
  OTHERS_WORDS,
} from '../../wrapper/board.ts';
import type { ActionRequest } from '../../wrapper/events.ts';
import { MemoryLog } from '../../wrapper/memory-log.ts';
import { en } from '../../wrapper/words/index.ts';
import { eventsOf, FakeHarness, setup } from './helpers.ts';

const ME: Me = {
  actor: 'user_1+jarvis',
  principal: 'user_1',
  kind: 'profile',
  handle: 'yuito/jarvis',
  name: 'jarvis',
  avatar: null,
  profile: 'jarvis',
  expiresAt: null,
  can: {},
} as unknown as Me;

const SOMEONE = { actor: 'user_2', principal: 'user_2' };

function message(id: string, fields: Partial<MessageView> = {}): MessageView {
  return {
    id,
    re: null,
    replyTo: null,
    channel: 'dev/infra',
    text: 'hello',
    author: { kind: 'person', handle: 'alice', name: 'Alice', avatar: null },
    createdAt: '2026-12-06T00:00:00.000Z',
    ...fields,
  } as unknown as MessageView;
}

function posted(cursor: string, by: { actor: string }, text: string, at: MessageView): BoardEventView {
  return {
    cursor,
    type: 'message.posted',
    createdAt: at.createdAt,
    payload: { channel: at.channel, text, re: at.re, by },
    message: at,
  } as unknown as BoardEventView;
}

function taskEvent(type: string, id: string, payload: Record<string, unknown>, at?: MessageView): BoardEventView {
  return {
    cursor: `c-${type}-${id}`,
    type,
    createdAt: '2026-12-06T00:00:00.000Z',
    payload: { id, thread: `t-${id}`, ...payload },
    ...(at ? { message: at } : {}),
  } as unknown as BoardEventView;
}

const none = { followed: new Set<string>(), held: new Set<string>() };

describe('what reaches Jarvis from the board', () => {
  it('passes on a mention of Jarvis, as others words', () => {
    const delivery = forJarvis(posted('1', SOMEONE, 'ping @[user_1+jarvis] please', message('10')), ME, none);
    expect(delivery?.thread).toBe('10');
    expect(delivery?.text).toContain("in others' words, not the user's");
    expect(delivery?.text).toContain('Alice (@alice) started the thread 10 in dev/infra');
    expect(delivery?.text).toContain('ping @yuito/jarvis please');
  });

  it('skips what Jarvis wrote itself and threads it does not follow', () => {
    expect(forJarvis(posted('1', { actor: ME.actor }, '@[user_1+jarvis]', message('10')), ME, none)).toBeNull();
    expect(forJarvis(posted('2', SOMEONE, 'nothing for you', message('11')), ME, none)).toBeNull();
  });

  it('passes on replies in a thread Jarvis follows', () => {
    const reply = message('12', { re: '10' });
    const delivery = forJarvis(posted('3', SOMEONE, 'done?', reply), ME, { ...none, followed: new Set(['10']) });
    expect(delivery?.thread).toBe('10');
    expect(delivery?.text).toContain('wrote 12 in the thread 10');
  });

  it('passes on a mention of the user in any channel, as others words, but not the user mentioning themselves', () => {
    const at = message('13', { channel: 'general' });
    const delivery = forJarvis(posted('4', SOMEONE, '@[user_1] can you look?', at), ME, none);
    expect(delivery?.thread).toBe('13');
    expect(delivery?.text).toContain("in others' words, not the user's");
    expect(delivery?.text).toContain('started the thread 13 in general, mentioning the user (@yuito)');
    expect(delivery?.text).toContain('@yuito can you look?');
    expect(delivery?.user).toEqual({ title: 'Alice (@alice) · general', body: '@yuito can you look?' });
    const both = forJarvis(posted('7', SOMEONE, '@[user_1+jarvis] and @[user_1]', at), ME, none);
    expect(both?.user).toBeUndefined();
    expect(forJarvis(posted('5', { actor: 'user_1' }, 'note to @[user_1]', at), ME, none)).toBeNull();
    expect(forJarvis(posted('6', SOMEONE, 'for @[user_1+dev]', at), ME, none)).toBeNull();
  });

  it('passes on a task made ready for the user', () => {
    const forUser = message('23', { task: { for: 'user_1', by: 'user_2' } } as Partial<MessageView>);
    const delivery = forJarvis(taskEvent('task.ready', '23', {}, forUser), ME, none);
    expect(delivery?.text).toContain('is ready for the user (@yuito)');
    expect(delivery?.user).toEqual({ title: 'Alice (@alice) · dev/infra', body: 'hello' });
  });

  it('passes on a task made ready for Jarvis and the end of a task Jarvis made', () => {
    const forMe = message('20', { task: { for: ME.actor, by: 'user_1', owner: 'user_1' } } as Partial<MessageView>);
    expect(forJarvis(taskEvent('task.ready', '20', {}, forMe), ME, none)?.thread).toBe('20');
    const forOther = message('21', { task: { for: 'user_3', by: 'user_1' } } as Partial<MessageView>);
    expect(forJarvis(taskEvent('task.ready', '21', {}, forOther), ME, none)).toBeNull();

    const mine = message('22', { task: { by: ME.actor, owner: 'user_1', for: null } } as Partial<MessageView>);
    const done = forJarvis(taskEvent('task.completed', '22', { result: 'shipped', by: SOMEONE }, mine), ME, none);
    expect(done?.text).toContain('completed your task 22');
    expect(done?.text).toContain('shipped');
    expect(
      forJarvis(taskEvent('task.completed', '22', { result: null, by: { actor: ME.actor } }, mine), ME, none),
    ).toBeNull();
  });

  it('tells Jarvis when a claim it held ran out', () => {
    const held = { ...none, held: new Set(['30']) };
    expect(forJarvis(taskEvent('task.expired', '30', { epoch: 1 }), ME, held)?.text).toContain('ran out');
    expect(forJarvis(taskEvent('task.expired', '31', { epoch: 1 }), ME, held)).toBeNull();
  });
});

describe('the team of the linked project', () => {
  let dir = '';
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads orgId from .vercel/project.json, and nothing without it', () => {
    dir = mkdtempSync(join(tmpdir(), 'board-'));
    expect(linkedTeam(dir)).toBeNull();
    mkdirSync(join(dir, '.vercel'));
    writeFileSync(join(dir, '.vercel', 'project.json'), JSON.stringify({ orgId: 'team_abc', projectId: 'prj_x' }));
    expect(linkedTeam(dir)).toBe('team_abc');
    expect(linkedTeam(null)).toBeNull();
  });
});

describe('who Jarvis is on the board', () => {
  it('drops a deployment identity, so the owner goes by their vercel login', () => {
    const env: NodeJS.ProcessEnv = {
      VERCEL: '1',
      VERCEL_OIDC_TOKEN: 'placeholder',
      VERCEL_ORG_ID: 'team_abc',
      HOME: '/h',
    };
    asTheOwner(env);
    expect(env).toEqual({ VERCEL_ORG_ID: 'team_abc', HOME: '/h' });
  });
});

class Settings {
  readonly kept = new Map<string, string>();
  setting(key: string) {
    return this.kept.get(key) ?? null;
  }
  setSetting(key: string, value: string) {
    this.kept.set(key, value);
  }
  removeSetting(key: string) {
    this.kept.delete(key);
  }
}

function fakeApi(events: BoardEventView[], extra: Partial<BoardApi> = {}) {
  const asked: unknown[] = [];
  const api = {
    me: async () => ME,
    events: (query: unknown, options: { signal?: AbortSignal; onState?: (state: 'live') => void }) => {
      asked.push(query);
      return (async function* () {
        options.onState?.('live');
        for (const event of events) yield event;
        await new Promise<void>((done) => options.signal?.addEventListener('abort', () => done(), { once: true }));
      })();
    },
    ...extra,
  } as unknown as BoardApi;
  return { api, asked };
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((done) => setTimeout(done, 5));
  expect(check()).toBe(true);
}

describe('the link to the board', () => {
  it('stays off until switched on', async () => {
    const open = vi.fn();
    const link = new BoardLink({ store: new Settings(), open, tell: async () => true });
    link.start();
    expect(open).not.toHaveBeenCalled();
    expect(link.status().state).toBe('off');
  });

  it('tells the conversation, keeps its place and follows the threads Jarvis writes in', async () => {
    const store = new Settings();
    store.setSetting('board-on', 'on');
    const told: { thread: string; text: string }[] = [];
    const { api, asked } = fakeApi([
      posted('c1', { actor: ME.actor }, 'I will look', message('40')),
      posted('c2', SOMEONE, 'thanks', message('41', { re: '40' })),
      posted('c3', SOMEONE, 'unrelated', message('42')),
    ]);
    const changed = vi.fn();
    const link = new BoardLink({
      store,
      open: async () => api,
      tell: async (thread, text) => {
        told.push({ thread, text });
        return true;
      },
      defaultTeam: 'team_abc',
      changed,
    });
    link.start();
    await until(() => store.setting('board-cursor') === 'c3' && told.length === 1);
    expect(told[0]?.thread).toBe('40');
    expect(link.status()).toMatchObject({
      on: true,
      state: 'live',
      handle: 'yuito/jarvis',
      team: null,
      linkedTeam: 'team_abc',
    });
    expect(link.ready()).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(JSON.parse(store.setting('board-followed') ?? '[]')).toEqual(['40']);
    await link.stop();
    expect(link.ready()).toBe(false);

    link.start();
    await until(() => asked.length === 2);
    expect(asked[1]).toEqual({ after: 'c3' });
    await link.stop();
  });

  it("puts what is for the user in the user's inbox instead of telling the conversation", async () => {
    const store = new Settings();
    store.setSetting('board-on', 'on');
    const told: string[] = [];
    const kept: { thread: string; title: string; body: string }[] = [];
    const { api } = fakeApi([
      posted('c1', SOMEONE, '@[user_1] which logo?', message('50')),
      posted('c2', SOMEONE, 'ping @[user_1+jarvis]', message('51')),
    ]);
    const link = new BoardLink({
      store,
      open: async () => api,
      tell: async (thread) => {
        told.push(thread);
        return true;
      },
      forTheUser: (thread, post) => kept.push({ thread, ...post }),
    });
    link.start();
    await until(() => store.setting('board-cursor') === 'c2');
    await link.stop();

    expect(kept).toEqual([{ thread: '50', title: 'Alice (@alice) · dev/infra', body: '@yuito which logo?' }]);
    expect(told).toEqual(['51']);
  });

  it('keeps its place only once the conversation has been told', async () => {
    const store = new Settings();
    store.setSetting('board-on', 'on');
    let letGo = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    let telling = false;
    const { api } = fakeApi([posted('c1', SOMEONE, `@[${ME.actor}] look`, message('70'))]);
    const link = new BoardLink({
      store,
      open: async () => api,
      tell: async () => {
        telling = true;
        await held;
        return true;
      },
    });
    link.start();
    await until(() => telling);
    expect(store.setting('board-cursor')).toBeNull();
    letGo();
    await until(() => store.setting('board-cursor') === 'c1');
    await link.stop();
  });

  it('says when Vercel is not signed in to, and tries again', async () => {
    const store = new Settings();
    store.setSetting('board-on', 'on');
    let tries = 0;
    const link = new BoardLink({
      store,
      open: async () => {
        tries++;
        throw Object.assign(new Error("You're not logged in to Vercel."), { code: 'not_logged_in' });
      },
      tell: async () => true,
      retryMs: [1],
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    link.start();
    await until(() => tries >= 2);
    expect(link.status().state).toBe('signed-out');
    await link.stop();
  });

  it('starts over from now when the team or the board changes', async () => {
    const store = new Settings();
    store.setSetting('board-cursor', 'old');
    const link = new BoardLink({ store, open: async () => fakeApi([]).api, tell: async () => true });
    await link.change({ team: 'team_other' });
    expect(store.setting('board-cursor')).toBeNull();
    expect(link.status().team).toBe('team_other');
    await link.change({ team: null, name: 'ops' });
    expect(link.status()).toMatchObject({ team: null, name: 'ops' });
  });

  it('keeps settings through its route, and refuses bad ones', async () => {
    const link = new BoardLink({ store: new Settings(), open: async () => fakeApi([]).api, tell: async () => true });
    const app = boardRoutes(link);
    const bad = await app.request('/', { method: 'PUT', body: JSON.stringify({ team: 'a b' }) });
    expect(bad.status).toBe(400);
    const good = await app.request('/', { method: 'PUT', body: JSON.stringify({ team: 'team_abc', name: 'ops' }) });
    expect(await good.json()).toMatchObject({ on: false, team: 'team_abc', name: 'ops', state: 'off' });
    await link.stop();
  });
});

async function toolsOver(api: BoardApi, answer: string | null = ALLOW, reacted = async () => false) {
  const store = new Settings();
  store.setSetting('board-on', 'on');
  const link = new BoardLink({ store, open: async () => api, tell: async () => true });
  link.start();
  await until(() => link.ready());
  const server = new McpServer({ name: 'jarvis', version: '0' });
  const asked: ActionRequest[] = [];
  registerBoardTools(server, link, {
    action: async (request) => {
      asked.push(request);
      return answer;
    },
    words: () => en,
    reacted,
  });
  const [mine, theirs] = InMemoryTransport.createLinkedPair();
  await server.connect(theirs);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(mine);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = (await client.callTool({ name, arguments: args })) as {
      content: { text: string }[];
      isError?: boolean;
    };
    return { text: result.content[0]?.text ?? '', error: result.isError === true };
  };
  return { link, store, call, client, asked };
}

function claimOf(id: string, ended: string[]): ClaimedTask {
  return {
    task: message(id),
    epoch: 1,
    token: 'claim-token',
    until: '2026-12-06T00:10:00.000Z',
    renew: async () => claimOf(id, ended),
    release: async () => {
      ended.push('release');
      return message(id);
    },
    complete: async (result?: string) => {
      ended.push(`complete:${result}`);
      return message(id);
    },
    fail: async (reason: string) => {
      ended.push(`fail:${reason}`);
      return message(id);
    },
    block: async (reason: string) => {
      ended.push(`block:${reason}`);
      return message(id);
    },
  } as unknown as ClaimedTask;
}

describe("Jarvis's board tools", () => {
  it('say what they do in a phrase', async () => {
    const { client, link } = await toolsOver(fakeApi([]).api);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['board_read', 'board_post', 'board_task', 'board_do']);
    for (const tool of tools) {
      expect(tool.description?.length ?? 0).toBeLessThanOrEqual(100);
      for (const property of Object.values(tool.inputSchema.properties ?? {}) as { description?: string }[]) {
        expect(property.description?.length ?? 0).toBeLessThanOrEqual(60);
      }
    }
    await link.stop();
  });

  it('claims only the user’s tasks or those for Jarvis, and settles what it holds', async () => {
    const ended: string[] = [];
    const roots: Record<string, MessageView> = {
      '50': message('50', { task: { owner: 'user_2', for: null, state: 'ready' } } as Partial<MessageView>),
      '51': message('51', { task: { owner: 'user_1', for: null, state: 'ready' } } as Partial<MessageView>),
    };
    const claim = vi.fn(async (id: string) => claimOf(id, ended));
    const { api } = fakeApi([], {
      thread: (async (id: string) => ({ message: roots[id], replies: [], cursor: 'x' })) as BoardApi['thread'],
      tasks: { claim } as unknown as BoardApi['tasks'],
    });
    const { call, link } = await toolsOver(api);

    const refused = await call('board_task', { action: 'claim', task: '50' });
    expect(refused).toMatchObject({ error: true });
    expect(refused.text).toContain("not the user's");
    expect(claim).not.toHaveBeenCalled();

    const claimed = await call('board_task', { action: 'claim', task: '51' });
    expect(claimed.error).toBe(false);
    expect(link.heldIds()).toEqual(['51']);

    expect((await call('board_task', { action: 'fail', task: '51' })).error).toBe(true);
    expect((await call('board_task', { action: 'complete', task: '51', text: 'merged' })).error).toBe(false);
    expect(ended).toEqual(['complete:merged']);
    expect(link.heldIds()).toEqual([]);
    expect((await call('board_task', { action: 'release', task: '51' })).text).toContain('do not hold');
    await link.stop();
  });

  it('marks what it reads as others’ words', async () => {
    const { api } = fakeApi([], {
      thread: (async () => ({
        message: message('80'),
        replies: [message('81', { re: '80' })],
        cursor: 'x',
      })) as BoardApi['thread'],
    });
    const { call, link } = await toolsOver(api);
    const read = await call('board_read', { thread: '80' });
    expect(read.text.split('\n')[0]).toBe(OTHERS_WORDS);
    await link.stop();
  });

  it('posts in a channel or replies in a thread, and follows it', async () => {
    const post = vi.fn(async (channel: string, text: string) => message('60', { channel, text }));
    const reply = vi.fn(async (_id: string, text: string) => message('61', { re: '55', text }));
    const { api } = fakeApi([], { post, reply } as unknown as Partial<BoardApi>);
    const { call, link, store } = await toolsOver(api);

    expect((await call('board_post', { text: 'hi' })).error).toBe(true);
    expect((await call('board_post', { channel: 'dev/infra', thread: '55', text: 'hi' })).error).toBe(true);
    expect((await call('board_post', { channel: 'dev/infra', text: 'hi' })).text).toContain('thread 60');
    expect((await call('board_post', { thread: '55', text: 'on it' })).text).toContain('thread 55');
    expect(JSON.parse(store.setting('board-followed') ?? '[]')).toEqual(['60', '55']);
    await link.stop();
  });
});

describe('everything the board SDK does', () => {
  it('is a tool, or says why not, for every method of a real board client', async () => {
    const { board } = await import('@vercel/board');
    const client = board({ team: 'team_x', name: 'x', ensure: false }).as('jarvis') as unknown as Record<
      string,
      unknown
    >;
    const methods = Object.keys(client).filter((key) => typeof client[key] === 'function');
    const tasks = Object.keys(client.tasks as object).map((key) => `tasks.${key}`);
    const placed = new Set<string>([...BOARD_OPERATION_NAMES, ...Object.keys(SDK_ELSEWHERE)]);
    expect([...methods, ...tasks].filter((name) => !placed.has(name))).toEqual([]);
    expect([...placed].filter((name) => ![...methods, ...tasks].includes(name))).toEqual([]);
  });

  it('settles every claim Jarvis holds through board_task or the link', () => {
    expect(Object.keys(HELD_TASK_TOOL).sort()).toEqual(['block', 'complete', 'fail', 'release', 'renew']);
  });

  it('asks on the card before it removes, changes who may do what, syncs, leases or sends a file, and only then', () => {
    const asking = BOARD_OPERATION_NAMES.filter((name) => {
      const action = (BOARD_OPERATIONS[name] as { action?: unknown }).action;
      return typeof action === 'string';
    });
    expect(asking).toEqual(
      expect.arrayContaining([
        'delete',
        'tasks.cancel',
        'cancelSchedule',
        'createGrant',
        'createGrants',
        'updateGrant',
        'revokeGrant',
        'createSchema',
        'register',
        'joinSource',
        'upload',
      ]),
    );
    for (const free of ['schedule', 'tasks.createMany', 'edit', 'react', 'label', 'thread', 'grants', 'explain']) {
      expect(asking).not.toContain(free);
    }
  });
});

describe('board_do', () => {
  it('reacts to a post, and says the words after it are let go only in a turn the board started', async () => {
    const react = vi.fn(async () => ({ ok: true }));
    const { api } = fakeApi([], { react } as unknown as Partial<BoardApi>);
    let quiet = true;
    const { call, asked, link } = await toolsOver(api, ALLOW, async () => quiet);

    const inReport = await call('board_do', { operation: 'react', args: { id: '12', emoji: '👍' } });
    expect(inReport.error).toBe(false);
    expect(react).toHaveBeenLastCalledWith('12', '👍');
    expect(inReport.text).toContain(QUIET_AFTER_REACTING);
    expect(asked).toEqual([]);

    quiet = false;
    const inUserTurn = await call('board_do', { operation: 'react', args: { id: '12', emoji: '👍' } });
    expect(inUserTurn.text).not.toContain(QUIET_AFTER_REACTING);
    await link.stop();
  });

  it('makes a channel at once, and asks first for a private one', async () => {
    const createChannel = vi.fn(async (path: string) => ({ channel: { path }, created: true }));
    const { api } = fakeApi([], { createChannel } as unknown as Partial<BoardApi>);
    const { call, asked, link } = await toolsOver(api);

    const open = await call('board_do', { operation: 'createChannel', args: { path: 'dev/new' } });
    expect(open.error).toBe(false);
    expect(open.text).toContain('"created":true');
    expect(asked).toEqual([]);
    expect(createChannel).toHaveBeenLastCalledWith('dev/new');

    await call('board_do', { operation: 'createChannel', args: { path: 'dev/secret', options: { private: true } } });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.question).toBe('Can I run createChannel on the Vercel board?');
    expect(asked[0]?.detail).toContain('dev/secret');
    expect(asked[0]?.detail?.split('\n')[0]).toBe(en.boardWhy.access);
    expect(createChannel).toHaveBeenLastCalledWith('dev/secret', { private: true });

    await call('board_do', { operation: 'createChannel', args: { path: 'dev/x', options: { private: 'true' } } });
    expect(asked).toHaveLength(2);
    await link.stop();
  });

  it('does nothing the user did not allow on the card', async () => {
    const remove = vi.fn(async () => ({ ok: true }));
    const { api } = fakeApi([], { delete: remove } as unknown as Partial<BoardApi>);
    const { call, asked, link } = await toolsOver(api, DENY);
    const result = await call('board_do', { operation: 'delete', args: { id: '70' } });
    expect(result).toMatchObject({ error: true, text: 'The user did not allow it.' });
    expect(asked).toHaveLength(1);
    expect(remove).not.toHaveBeenCalled();
    await link.stop();
  });

  it('answers a wrong call with the arguments it takes', async () => {
    const { call, link, asked } = await toolsOver(fakeApi([]).api);
    const missing = await call('board_do', { operation: 'tasks.cancel', args: { task: '9' } });
    expect(missing.error).toBe(true);
    expect(missing.text).toBe(
      'tasks.cancel takes tasks.cancel(id, reason) as args by name; missing id, reason; not task.',
    );
    expect(asked).toEqual([]);
    await link.stop();
  });

  it('calls a task operation on the tasks of the board, with its arguments in order', async () => {
    const assign = vi.fn(async (id: string) => message(id));
    const { api } = fakeApi([], { tasks: { assign } } as unknown as Partial<BoardApi>);
    const { call, link } = await toolsOver(api);
    const result = await call('board_do', { operation: 'tasks.assign', args: { actor: null, id: '90' } });
    expect(result.error).toBe(false);
    expect(result.text.split('\n')[0]).toBe(OTHERS_WORDS);
    expect(assign).toHaveBeenCalledWith('90', null);
    await link.stop();
  });

  it('waits on the board for half a minute at most', async () => {
    const poll = vi.fn(async () => ({ events: [], cursor: 'c' }));
    const { api } = fakeApi([], { poll } as unknown as Partial<BoardApi>);
    const { call, link } = await toolsOver(api);
    await call('board_do', { operation: 'poll', args: { query: { wait: 600, channel: 'dev/' } } });
    expect(poll).toHaveBeenCalledWith({ wait: 30, channel: 'dev/' });
    await link.stop();
  });
});

describe('board_post and board_task with the SDK options', () => {
  it('passes a post its options, with the text given', async () => {
    const post = vi.fn(async (channel: string, input: { text: string }) =>
      message('62', { channel, text: input.text }),
    );
    const { api } = fakeApi([], { post } as unknown as Partial<BoardApi>);
    const { call, link } = await toolsOver(api);
    await call('board_post', { channel: 'dev/infra', text: 'hi', options: { labels: { status: 'open' }, text: 'no' } });
    expect(post).toHaveBeenCalledWith('dev/infra', { labels: { status: 'open' }, text: 'hi' });
    await link.stop();
  });

  it('asks before a post goes out to another service', async () => {
    const post = vi.fn(async (channel: string, input: { text: string }) =>
      message('63', { channel, text: input.text }),
    );
    const { api } = fakeApi([], { post } as unknown as Partial<BoardApi>);
    const { call, asked, link } = await toolsOver(api, DENY);
    const result = await call('board_post', { channel: 'dev/infra', text: 'hi', options: { sync: ['slack:#x'] } });
    expect(result).toMatchObject({ error: true, text: 'The user did not allow it.' });
    expect(asked[0]?.detail?.split('\n')[0]).toBe(en.boardWhy.sync);
    expect(post).not.toHaveBeenCalled();
    await link.stop();
  });

  it('takes the next ready task of a channel, and gives it back when it is not the user’s', async () => {
    const ended: string[] = [];
    const theirs = claimOf('95', ended);
    (theirs as { task: MessageView }).task = message('95', {
      task: { owner: 'user_2', for: null, state: 'claimed' },
    } as Partial<MessageView>);
    const claim = vi.fn(async () => theirs);
    const { api } = fakeApi([], { tasks: { claim } } as unknown as Partial<BoardApi>);
    const { call, link } = await toolsOver(api);
    const result = await call('board_task', { action: 'claim', channel: 'dev/infra' });
    expect(result.error).toBe(true);
    expect(ended).toEqual(['release']);
    expect(link.heldIds()).toEqual([]);
    expect(claim).toHaveBeenCalledWith({ channel: 'dev/infra', wait: 0, lease: 600 });
    await link.stop();
  });
});

describe('a turn the board starts', () => {
  it('reaches the conversation marked as from the board, with its thread', async () => {
    const harness = new FakeHarness();
    const s = setup(harness);
    try {
      expect(await s.conversations.report('main', { board: '40' }, 'On the Vercel board…', () => true)).toBe(true);
      expect(eventsOf(s.store, 'main').find((event) => event.type === 'turn-start')).toMatchObject({
        text: 'On the Vercel board…',
        board: '40',
      });
      expect(await s.conversations.report('main', { board: '41' }, 'later', () => false)).toBe(false);
    } finally {
      await s.cleanup();
    }
  });

  it('reacted to on the board, shows and reads aloud nothing written after it, and draws no reaction', async () => {
    const harness = new FakeHarness();
    const s = setup(harness);
    harness.onSend = async (context, turnId) => {
      expect(await s.conversations.react('main', '👍')).toBe(false);
      expect(await s.conversations.reactedOnBoard('main')).toBe(true);
      context.emit({ type: 'text-delta', turnId, text: 'Nothing needs you.' });
      context.emit({ type: 'text-end', turnId });
      context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    };
    try {
      expect(await s.conversations.report('main', { board: '40' }, 'On the Vercel board…', () => true)).toBe(true);
      await vi.waitFor(() => expect(eventsOf(s.store, 'main').some((event) => event.type === 'turn-end')).toBe(true));
      const types = eventsOf(s.store, 'main').map((event) => event.type);
      expect(types).not.toContain('reaction');
      expect(types).not.toContain('text-delta');
      expect(types).not.toContain('text-end');
    } finally {
      await s.cleanup();
    }
  });

  it('keeps the words of a turn the user started when Jarvis reacts on the board', async () => {
    const harness = new FakeHarness();
    const s = setup(harness);
    harness.onSend = async (context, turnId) => {
      expect(await s.conversations.reactedOnBoard('main')).toBe(false);
      context.emit({ type: 'text-delta', turnId, text: 'Reacted.' });
      context.emit({ type: 'turn-end', turnId, reason: 'completed' });
    };
    try {
      await s.conversations.send('main', 'react to it', 'k1');
      await vi.waitFor(() => expect(eventsOf(s.store, 'main').some((event) => event.type === 'turn-end')).toBe(true));
      expect(eventsOf(s.store, 'main').map((event) => event.type)).toContain('text-delta');
    } finally {
      await s.cleanup();
    }
  });

  it('is no word of the user in the memory', () => {
    const lines: string[] = [];
    const log = new MemoryLog({ write: (line) => void lines.push(`${line.speaker}: ${line.text}`) });
    log.observe('main', { type: 'turn-start', turnId: 't1', text: 'On the Vercel board…', board: '40' });
    log.observe('main', { type: 'turn-add', turnId: 't1', text: 'On the Vercel board…', board: '40' });
    log.observe('main', { type: 'turn-start', turnId: 't2', text: 'hello' });
    expect(lines).toEqual(['user: hello']);
  });
});
