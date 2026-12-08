import type { Options, Query, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { afterEach, describe, expect, it } from 'vitest';

import type { ClaudeAuth } from '../../wrapper/claude-code/harness.ts';
import { ClaudeTidier, CLEAR_COMMAND, TIDY_MODEL } from '../../wrapper/claude-code/tidier.ts';
import { waitFor } from './helpers.ts';

class FakeProcess {
  readonly options: Options;
  readonly taken: string[] = [];
  closed = false;
  #out: (SDKMessage | null)[] = [];
  #waiting: (() => void) | null = null;

  constructor(prompt: AsyncIterable<SDKUserMessage>, options: Options) {
    this.options = options;
    void (async () => {
      for await (const message of prompt) this.taken.push(message.message.content as string);
    })();
  }

  query(): Query {
    const next = async (): Promise<IteratorResult<SDKMessage, void>> => {
      for (;;) {
        if (this.closed) return { value: undefined, done: true };
        const item = this.#out.shift();
        if (item === null) return { value: undefined, done: true };
        if (item) return { value: item, done: false };
        await new Promise<void>((resolve) => {
          this.#waiting = resolve;
        });
      }
    };
    const q = {
      next,
      return: async () => ({ value: undefined, done: true }),
      [Symbol.asyncIterator]: () => q,
      close: () => {
        this.closed = true;
        this.#wake();
      },
    };
    return q as unknown as Query;
  }

  answer(result: string, subtype = 'success') {
    this.#out.push({ type: 'result', subtype, result } as unknown as SDKMessage);
    this.#wake();
  }

  die() {
    this.#out.push(null);
    this.#wake();
  }

  #wake() {
    const waiting = this.#waiting;
    this.#waiting = null;
    waiting?.();
  }
}

let tidier: ClaudeTidier | null = null;
afterEach(() => {
  tidier?.close();
  tidier = null;
});

function start(auth: () => ClaudeAuth = () => 'subscription') {
  const processes: FakeProcess[] = [];
  tidier = new ClaudeTidier({
    claudeBin: '/bin/claude',
    env: () => ({ HOME: '/home/owner' }),
    auth,
    query: ({ prompt, options }) => {
      const process = new FakeProcess(prompt, options);
      processes.push(process);
      return process.query();
    },
  });
  return { tidier, processes };
}

const ask = (t: ClaudeTidier, prompt: string, signal = new AbortController().signal) =>
  t.tidy({ system: 'Tidy.', prompt, signal });

describe("the tidier on Jarvis's own Claude Code", () => {
  it('keeps one Claude Code with no tools, settings or session, and clears it after each tidy', async () => {
    const s = start();
    const first = ask(s.tidier, 'えーと 明日');
    const claude = await waitFor(() => s.processes[0]);
    await waitFor(() => claude.taken.length === 1);
    claude.answer('明日。');
    expect(await first).toBe('明日。');
    await waitFor(() => claude.taken.length === 2);
    expect(claude.taken[1]).toBe(CLEAR_COMMAND);
    claude.answer('');
    const second = ask(s.tidier, 'はい');
    await waitFor(() => claude.taken.length === 3);
    claude.answer('はい。');
    expect(await second).toBe('はい。');
    expect(s.processes).toHaveLength(1);
    expect(claude.options).toMatchObject({
      pathToClaudeCodeExecutable: '/bin/claude',
      tools: [],
      settingSources: [],
      strictMcpConfig: true,
      persistSession: false,
      systemPrompt: 'Tidy.',
      model: TIDY_MODEL,
      settings: {},
    });
    expect(claude.options.mcpServers).toBeUndefined();
  });

  it('starts when warmed, before the first words', () => {
    const s = start();
    s.tidier.warm('Tidy.');
    s.tidier.warm('Tidy.');
    expect(s.processes).toHaveLength(1);
  });

  it('reads an API key through the Keychain helper only while it is picked, starting again when that changes', async () => {
    let auth: ClaudeAuth = 'api-key';
    const s = start(() => auth);
    s.tidier.warm('Tidy.');
    expect(s.processes[0]?.options.settings).toMatchObject({ apiKeyHelper: expect.any(String) });
    auth = 'subscription';
    s.tidier.warm('Tidy.');
    expect(s.processes).toHaveLength(2);
    expect(s.processes[0]?.closed).toBe(true);
    expect(s.processes[1]?.options.settings).toEqual({});
  });

  it('answers nothing for a failed turn', async () => {
    const s = start();
    const answer = ask(s.tidier, 'x');
    await waitFor(() => s.processes[0]?.taken.length === 1);
    s.processes[0]?.answer('', 'error_during_execution');
    expect(await answer).toBeNull();
  });

  it('gives up on a slow tidy, closes that Claude Code and has a fresh one ready', async () => {
    const s = start();
    const stop = new AbortController();
    const answer = ask(s.tidier, 'x', stop.signal);
    await waitFor(() => s.processes[0]?.taken.length === 1);
    stop.abort();
    expect(await answer).toBeNull();
    expect(s.processes[0]?.closed).toBe(true);
    expect(s.processes).toHaveLength(2);
    const next = ask(s.tidier, 'y');
    await waitFor(() => s.processes[1]?.taken.includes('y'));
    s.processes[1]?.answer('Y.');
    expect(await next).toBe('Y.');
  });

  it('starts again after Claude Code ends', async () => {
    const s = start();
    const answer = ask(s.tidier, 'x');
    await waitFor(() => s.processes[0]?.taken.length === 1);
    s.processes[0]?.die();
    expect(await answer).toBeNull();
    const next = ask(s.tidier, 'y');
    await waitFor(() => s.processes[1]?.taken.includes('y'));
    s.processes[1]?.answer('Y.');
    expect(await next).toBe('Y.');
  });

  it('lets Claude Code go after a quiet while', async () => {
    const processes: FakeProcess[] = [];
    tidier = new ClaudeTidier({
      claudeBin: '/bin/claude',
      env: () => ({}),
      auth: () => 'subscription',
      idleMs: 20,
      query: ({ prompt, options }) => {
        const process = new FakeProcess(prompt, options);
        processes.push(process);
        return process.query();
      },
    });
    tidier.warm('Tidy.');
    await waitFor(() => processes[0]?.closed);
  });
});
