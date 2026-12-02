// Pi as a harness: pi-agent-core runs inside the wrapper, one agent per conversation, on a model the owner
// picks (JARVIS_PI_MODEL) and pays for with that provider's own key, which pi-ai reads from the provider's
// environment variable. Its tools are the wrapper's MCP server (tools.ts), so Mac steps pass the same policy as
// Claude Code's, and its history is kept in the wrapper's SQLite file, so a restart picks the talk up again.
import { randomUUID } from 'node:crypto';
import { Agent, type AgentMessage, type AgentTool, type ThinkingLevel } from '@earendil-works/pi-agent-core';
import type { Api, Model, Models } from '@earendil-works/pi-ai';
import { type AlwaysContext, alwaysWarning } from '../always.ts';
import type { NoticeKind } from '../events.ts';
import { type Extensions, fingerprint } from '../extensions.ts';
import type { HarnessContext, HarnessEvent, HarnessSession } from '../harness.ts';
import {
  type AddedServers,
  connectAddedServers,
  readSkillTool,
  serverInstructions,
  skillsInstructions,
} from './added.ts';
import { connectMcpTools, JARVIS_TOOL_PREFIX, type McpTools } from './tools.ts';

const NO_EXTENSIONS: Extensions = { mcpServers: [], plugins: [], skills: [] };

/** Where a conversation's messages are kept between runs (the wrapper's Store). */
export interface TranscriptStore {
  loadTranscript(id: string): unknown[] | null;
  saveTranscript(id: string, messages: unknown[]): void;
}

export interface PiOptions {
  models: Models;
  model: Model<Api>;
  thinkingLevel?: ThinkingLevel;
  /** Jarvis's base instructions, the system prompt. */
  instructions: string;
  /** SOUL.md and what the owner always loads (always.ts), read each time the agent is built. */
  always?: AlwaysContext;
  transcripts: TranscriptStore;
  /** How long a question to the owner waits; a tool call may wait that long and a little more. */
  askTimeoutMs: number;
  /** Replaces fetch for the MCP connection (tests reach the wrapper's app without a port). */
  fetch?: typeof fetch;
  /** How long a stop waits for the agent to settle. */
  stopTimeoutMs?: number;
  /**
   * The MCP servers and skills the owner added (extensions.ts; plugins are Claude Code's own). When they change,
   * the next message builds the agent again on the same kept talk.
   */
  extensions?: { extensions(): Extensions };
  /** Connects the added servers (tests stand in for it). */
  connectAdded?: typeof connectAddedServers;
}

/** Pi's own way to ask the owner to pick, like Claude Code's AskUserQuestion. */
export const ASK_OWNER_TOOL = 'ask_owner';
const MAX_OPTIONS = 4;

export class PiHarness {
  readonly name = 'pi';
  readonly #options: PiOptions;

  constructor(options: PiOptions) {
    this.#options = options;
  }

  async start(context: HarnessContext): Promise<HarnessSession> {
    return new PiSession(this.#options, context);
  }
}

class PiSession implements HarnessSession {
  readonly resumeId: string;
  readonly #options: PiOptions;
  readonly #context: HarnessContext;
  #agent: Agent | null = null;
  #tools: McpTools | null = null;
  #added: AddedServers | null = null;
  /** What the owner had added when the agent was built. */
  #extensionsSeen = '';
  #turnId: string | null = null;
  /** True once the turn has said something, so the next answer after a tool starts on a new paragraph. */
  #saidSomething = false;
  #breakBeforeNext = false;
  #closed = false;

  constructor(options: PiOptions, context: HarnessContext) {
    this.#options = options;
    this.#context = context;
    this.resumeId = context.resumeId ?? randomUUID();
  }

  async send(turnId: string, text: string): Promise<void> {
    if (this.#agent && this.#extensionsChanged()) await this.#rebuild();
    const agent = await this.#ensureAgent();
    this.#turnId = turnId;
    this.#saidSomething = false;
    this.#breakBeforeNext = false;
    // The words are taken once the agent has them; the answer comes as events and ends with turn-end.
    void agent.prompt(text).then(
      () => this.#finish(turnId),
      (error: unknown) => this.#fail(turnId, error),
    );
  }

  async abort(): Promise<void> {
    const turnId = this.#turnId;
    if (!turnId) return;
    this.#turnId = null;
    const agent = this.#agent;
    if (agent) {
      agent.abort();
      await within(agent.waitForIdle(), this.#options.stopTimeoutMs ?? 10_000);
      this.#save();
    }
    this.#emit({ type: 'turn-end', turnId, reason: 'aborted' });
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    const agent = this.#agent;
    if (agent) {
      agent.abort();
      await within(agent.waitForIdle(), this.#options.stopTimeoutMs ?? 10_000);
      this.#save();
    }
    await this.#tools?.close().catch(() => undefined);
    this.#tools = null;
    await this.#added?.close().catch(() => undefined);
    this.#added = null;
  }

  /** What the owner added, and what Jarvis always loads, changed since the agent was built. */
  #extensionsChanged(): boolean {
    const extensions = this.#options.extensions?.extensions() ?? NO_EXTENSIONS;
    return this.#fingerprint(extensions) !== this.#extensionsSeen;
  }

  /**
   * Taken before SOUL.md and the list are read for the start, so a change made in between costs one more
   * restart at the next message, never a SOUL.md or a list left stale.
   */
  #fingerprint(extensions: Extensions): string {
    return fingerprint(extensions) + (this.#options.always?.fingerprint() ?? '');
  }

  /** The entries last warned about, so the same warning is not shown again. */
  #unread = '';

  /** SOUL.md and the list, for the system prompt; a warning names whatever could not be read. */
  async #always(): Promise<string> {
    const always = this.#options.always;
    if (!always) return '';
    const loaded = await always.load().catch((error: unknown) => ({ text: '', failed: [String(error)] }));
    // Once per change: a resume or a compaction that finds the same entries unreadable says nothing new.
    const unread = loaded.failed.join('\n');
    if (unread && unread !== this.#unread) this.#notice('warning', alwaysWarning(loaded.failed));
    this.#unread = unread;
    return [always.soul(), loaded.text]
      .filter(Boolean)
      .map((part) => `\n\n${part}`)
      .join('');
  }

  /** Builds the agent again, on the talk kept so far, so what the owner added is picked up. */
  async #rebuild(): Promise<void> {
    // A stopped turn may still be finishing a call on the added servers; they are closed only once it is idle.
    const agent = this.#agent;
    if (agent && !(await within(agent.waitForIdle(), this.#options.stopTimeoutMs ?? 10_000))) {
      this.#notice('failed', 'まだ前の作業を止めているところです。少し待ってから、もう一度話しかけてください。');
      throw new Error('Pi is still stopping the last turn');
    }
    this.#save();
    this.#agent = null;
    await this.#added?.close().catch(() => undefined);
    this.#added = null;
  }

  async #ensureAgent(): Promise<Agent> {
    if (this.#agent) return this.#agent;
    const options = this.#options;
    if (!this.#tools) {
      try {
        this.#tools = await connectMcpTools({
          url: this.#context.mcp.url,
          token: this.#context.mcp.token,
          // A Mac step may wait on the owner's answer on the card before it runs.
          timeoutMs: options.askTimeoutMs + 60_000,
          fetch: options.fetch,
        });
      } catch (error) {
        this.#notice('failed', 'Jarvis の道具につながりませんでした。もう一度話しかけてください。');
        throw error;
      }
    }
    const extensions = options.extensions?.extensions() ?? NO_EXTENSIONS;
    this.#extensionsSeen = this.#fingerprint(extensions);
    const added = await (options.connectAdded ?? connectAddedServers)(extensions.mcpServers, {
      timeoutMs: options.askTimeoutMs + 60_000,
      ask: (request) => this.#context.ask(request),
    });
    // Closed while connecting: nothing would close these later (a stdio server is a process of its own).
    if (this.#closed) {
      await added.close().catch(() => undefined);
      throw new Error('Pi session closed');
    }
    this.#added = added;
    if (this.#added.failed.length > 0) {
      this.#notice('failed', `MCP サーバー ${this.#added.failed.join('、')} につながりませんでした。`);
    }
    const skills = extensions.skills.length > 0 ? [readSkillTool(extensions.skills)] : [];
    const always = await this.#always();
    const agent = new Agent({
      initialState: {
        systemPrompt:
          options.instructions +
          always +
          jarvisInstructions(this.#tools.instructions) +
          serverInstructions(this.#added.instructions) +
          skillsInstructions(extensions.skills),
        model: options.model,
        ...(options.thinkingLevel ? { thinkingLevel: options.thinkingLevel } : {}),
        tools: [...this.#tools.tools, ...this.#added.tools, ...skills, this.#askOwnerTool()],
        messages: restored(options.transcripts.loadTranscript(this.resumeId)),
      },
      streamFn: options.models.streamSimple.bind(options.models),
      sessionId: this.resumeId,
      // No attribution headers: requests name neither pi nor the owner.
      identity: { attribution: null },
    });
    agent.subscribe((event) => {
      const turnId = this.#turnId;
      if (!turnId) return;
      if (event.type === 'message_start' && event.message.role === 'assistant') {
        this.#breakBeforeNext = this.#saidSomething;
      } else if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
        const delta = event.assistantMessageEvent.delta;
        if (!delta) return;
        const text = this.#breakBeforeNext ? `\n\n${delta}` : delta;
        this.#breakBeforeNext = false;
        this.#saidSomething = true;
        this.#emit({ type: 'text-delta', turnId, text });
      }
    });
    this.#agent = agent;
    return agent;
  }

  /** Asks the user to pick one option on the card and by voice. */
  #askOwnerTool(): AgentTool {
    return {
      name: ASK_OWNER_TOOL,
      label: 'Ask the user',
      description: `Asks the user to pick one of the options. It shows on the screen and is read aloud. Give 2 to ${MAX_OPTIONS} short options. Returns the words of the option picked, or "No answer" when there is none.`,
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'What to ask (one sentence)' },
          options: {
            type: 'array',
            items: { type: 'string' },
            minItems: 2,
            maxItems: MAX_OPTIONS,
            description: "The options' words",
          },
        },
        required: ['question', 'options'],
        additionalProperties: false,
      },
      executionMode: 'sequential',
      execute: async (_toolCallId, params) => {
        const { question, options } = params as { question: string; options: string[] };
        const labels = options.slice(0, MAX_OPTIONS);
        const choice = await this.#context.ask({
          kind: 'question',
          question,
          options: labels.map((label, index) => ({ id: String(index + 1), label })),
        });
        const picked = choice === null ? undefined : labels[Number(choice) - 1];
        return { content: [{ type: 'text', text: picked ?? 'No answer' }], details: undefined };
      },
    };
  }

  #finish(turnId: string): void {
    this.#save();
    if (this.#turnId !== turnId) return; // stopped meanwhile; abort() already ended it
    this.#turnId = null;
    const last = this.#agent?.state.messages.at(-1);
    const stopReason = last && last.role === 'assistant' ? last.stopReason : undefined;
    if (stopReason === 'error') {
      const errorMessage = last && last.role === 'assistant' ? (last.errorMessage ?? '') : '';
      console.error(`[jarvis] pi turn ${turnId} in ${this.#context.conversationId} failed: ${errorMessage}`);
      const [kind, message] = errorNotice(errorMessage);
      this.#notice(kind, message);
      this.#emit({ type: 'turn-end', turnId, reason: 'failed' });
      return;
    }
    this.#emit({ type: 'turn-end', turnId, reason: stopReason === 'aborted' ? 'aborted' : 'completed' });
  }

  #fail(turnId: string, error: unknown): void {
    console.error(`[jarvis] pi turn ${turnId} in ${this.#context.conversationId} failed:`, error);
    this.#save();
    if (this.#turnId !== turnId) return;
    this.#turnId = null;
    this.#notice('failed', 'Pi の側でエラーが起きました。もう一度話しかけてください。');
    this.#emit({ type: 'turn-end', turnId, reason: 'failed' });
  }

  #save(): void {
    const agent = this.#agent;
    if (!agent) return;
    try {
      this.#options.transcripts.saveTranscript(this.resumeId, kept(agent.state.messages));
    } catch (error) {
      console.error(`[jarvis] could not keep the pi conversation ${this.#context.conversationId}:`, error);
    }
  }

  #emit(event: HarnessEvent): void {
    if (!this.#closed) this.#context.emit(event);
  }

  #notice(kind: NoticeKind, message: string): void {
    this.#emit({ type: 'notice', kind, message });
  }
}

/**
 * The messages kept between runs: what was said and done, without the system messages, which the agent writes
 * again from today's instructions and tools when it starts.
 */
function kept(messages: readonly AgentMessage[]): unknown[] {
  return messages.filter((message) => message.role !== 'system');
}

function restored(messages: unknown[] | null): AgentMessage[] {
  if (!messages) return [];
  return (messages as AgentMessage[]).filter(
    (message) => message && typeof message === 'object' && 'role' in message && message.role !== 'system',
  );
}

/** What the person is told when the model's answer ends on an error, in plain words. */
export function errorNotice(errorMessage: string): [NoticeKind, string] {
  if (
    /api[ _-]?key|not configured|unauthori[sz]ed|authenticat|\b401\b|\b403\b|credential|no auth/i.test(errorMessage)
  ) {
    return [
      'sign-in',
      'Pi が使うモデルの API キーが見つからないか、使えませんでした。Jarvis を起動するときに、そのモデルの API キーを設定してください。',
    ];
  }
  if (/rate.?limit|\b429\b|quota|billing|credit|overloaded|\b529\b/i.test(errorMessage)) {
    return ['limit', 'モデルの利用上限に達しました。時間をおいてもう一度話しかけてください。'];
  }
  return ['failed', 'モデルの側でエラーが起きました。もう一度話しかけてください。'];
}

/** True when the promise settles within the time, false otherwise. */
async function within(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([promise.then(() => true as const), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** The jarvis server's own instructions, naming its tools as Pi sees them. */
function jarvisInstructions(text: string): string {
  if (!text) return '';
  return `\n\nHow to use Jarvis's own tools (named ${JARVIS_TOOL_PREFIX}<tool> here):\n${text}`;
}
