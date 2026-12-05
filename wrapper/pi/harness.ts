// Pi as a harness: pi-agent-core runs inside the wrapper, one agent per conversation, on a model the owner
// picks (JARVIS_PI_MODEL) and pays for with that provider's own key, which pi-ai reads from the provider's
// environment variable. Its tools are the wrapper's MCP server (tools.ts), so Mac steps pass the same policy as
// Claude Code's, and its history is kept in the wrapper's SQLite file, so a restart picks the talk up again.
import { randomUUID } from 'node:crypto';

import { Agent, type AgentMessage, type AgentTool, type ThinkingLevel } from '@earendil-works/pi-agent-core';
import type { Api, Model, Models, Usage } from '@earendil-works/pi-ai';

import { type AlwaysContext, type AlwaysLoaded, alwaysWarning } from '../always.ts';
import type { ContextUse, NoticeKind } from '../events.ts';
import { type Extensions, fingerprint } from '../extensions.ts';
import type { HarnessContext, HarnessEvent, HarnessSession, ModelChoice } from '../harness.ts';
import { languageInstruction } from '../instructions.ts';
import { drawsOnPanel, toolLabel } from '../tool-labels.ts';
import { type Words, wordsFor } from '../words/index.ts';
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
  /** The model when the owner picked none (JARVIS_PI_MODEL). */
  model: Model<Api>;
  /** The models the owner can switch a conversation to on the panel (JARVIS_PI_MODELS), by `provider/model-id`. */
  choices?: readonly PiModelChoice[];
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

export interface PiModelChoice extends ModelChoice {
  model: Model<Api>;
}

/** A Pi model as the panel and the owner's settings name it. */
export function piModelId(model: Model<Api>): string {
  return `${model.provider}/${model.id}`;
}

/** Pi's own way to ask the owner to pick, like Claude Code's AskUserQuestion. */
export const ASK_OWNER_TOOL = 'ask_owner';
const MAX_OPTIONS = 4;

export class PiHarness {
  readonly name = 'pi';
  readonly models: readonly ModelChoice[];
  readonly #options: PiOptions;

  constructor(options: PiOptions) {
    this.#options = options;
    this.models = (options.choices ?? []).map(({ id, label }) => ({ id, label }));
  }

  defaultModelLabel(w: Words): string {
    return w.model.defaultOf(this.#options.model.name);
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
  /** The model the owner picked (null: the default), and the one the agent was built with. */
  #picked: string | null;
  #built: string | null = null;
  /**
   * What the agent's instructions told it of the language and the assistant's name; a new pick or name rebuilds it
   * before the next message.
   */
  #builtLanguage: string | null = null;
  /**
   * The talk as it is in memory, carried from one agent to the next while one is built again. A transcript
   * write that failed would otherwise come back as the older talk, losing the messages since.
   */
  #carried: AgentMessage[] | null = null;
  #turnId: string | null = null;
  /** True once the turn has said something, so the next answer after a tool starts on a new paragraph. */
  #saidSomething = false;
  #breakBeforeNext = false;
  #closed = false;

  constructor(options: PiOptions, context: HarnessContext) {
    this.#options = options;
    this.#context = context;
    this.resumeId = context.resumeId ?? randomUUID();
    this.#picked = context.model;
  }

  setModel(model: string | null): void {
    this.#picked = model;
  }

  /** True until the next message builds the agent with the model picked since it was last built. */
  get modelPending(): boolean {
    return this.#picked !== this.#built;
  }

  /** The model to think with: the owner's pick when Pi still knows it, else the default. */
  #model(): Model<Api> {
    return this.#options.choices?.find((choice) => choice.id === this.#picked)?.model ?? this.#options.model;
  }

  async send(turnId: string, text: string): Promise<void> {
    if (
      this.#agent &&
      (this.#extensionsChanged() || this.#picked !== this.#built || this.#told() !== this.#builtLanguage)
    ) {
      await this.#rebuild();
    }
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

  /**
   * Gives words said while the turn works to the agent as steering: it takes them in after its current step and
   * goes on with them in this turn. False when no turn is running.
   */
  async add(turnId: string, text: string): Promise<boolean> {
    const agent = this.#agent;
    if (this.#closed || !agent || this.#turnId !== turnId) return false;
    agent.steer({ role: 'user', content: text, timestamp: Date.now() });
    return true;
  }

  async abort(): Promise<void> {
    const turnId = this.#turnId;
    if (!turnId) return;
    this.#turnId = null;
    const agent = this.#agent;
    if (agent) {
      // Words said during the turn that it had not taken in yet go with it.
      agent.clearAllQueues();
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

  /** The language and the name, as told in the instructions. */
  #told(): string {
    return languageInstruction(this.#context.language(), this.#context.assistant?.());
  }

  /** SOUL.md and the list, for the system prompt; a warning names whatever could not be read. */
  async #always(): Promise<string> {
    const always = this.#options.always;
    if (!always) return '';
    const loaded = await always.load().catch((error: unknown): AlwaysLoaded => ({
      text: '',
      failed: [{ why: { kind: 'error', message: String(error) } }],
    }));
    // Once per change: a resume or a compaction that finds the same entries unreadable says nothing new.
    const unread = loaded.failed.length > 0 ? JSON.stringify(loaded.failed) : '';
    if (unread && unread !== this.#unread) this.#notice('warning', alwaysWarning(loaded.failed, this.#words()));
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
      this.#notice('failed', this.#words().notice.stillStopping);
      throw new Error('Pi is still stopping the last turn');
    }
    // Without the old system message: the next agent writes its own (language, always-load, servers).
    this.#carried = agent ? restored(agent.state.messages) : null;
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
        this.#notice('failed', this.#words().notice.noTools);
        throw error;
      }
    }
    const extensions = options.extensions?.extensions() ?? NO_EXTENSIONS;
    this.#extensionsSeen = this.#fingerprint(extensions);
    const added = await (options.connectAdded ?? connectAddedServers)(extensions.mcpServers, {
      timeoutMs: options.askTimeoutMs + 60_000,
      ask: (request) => this.#context.ask(request),
      words: () => this.#words(),
    });
    // Closed while connecting: nothing would close these later (a stdio server is a process of its own).
    if (this.#closed) {
      await added.close().catch(() => undefined);
      throw new Error('Pi session closed');
    }
    this.#added = added;
    if (this.#added.failed.length > 0) {
      this.#notice('failed', this.#words().notice.serversFailed(this.#added.failed));
    }
    const allSkills = extensions.skills;
    const skills = allSkills.length > 0 ? [readSkillTool(allSkills)] : [];
    const model = this.#model();
    this.#built = this.#picked;
    const told = this.#told();
    this.#builtLanguage = told;
    const messages = this.#carried ?? restored(options.transcripts.loadTranscript(this.resumeId));
    const always = await this.#always();
    const agent = new Agent({
      initialState: {
        systemPrompt:
          `${options.instructions}\n\n${told}` +
          always +
          jarvisInstructions(this.#tools.instructions) +
          serverInstructions(this.#added.instructions) +
          skillsInstructions(allSkills),
        model,
        ...(options.thinkingLevel ? { thinkingLevel: options.thinkingLevel } : {}),
        tools: [...this.#tools.tools, ...this.#added.tools, ...skills, this.#askOwnerTool()],
        messages,
      },
      streamFn: options.models.streamSimple.bind(options.models),
      sessionId: this.resumeId,
      // No attribution headers: requests name neither pi nor the owner.
      identity: { attribution: null },
    });
    this.#carried = null;
    this.#status(model, lastUsage(messages));
    agent.subscribe((event) => {
      if (event.type === 'message_end' && event.message.role === 'assistant') {
        this.#status(model, event.message.usage);
      }
      const turnId = this.#turnId;
      if (!turnId) return;
      if (
        (event.type === 'tool_execution_start' || event.type === 'tool_execution_end') &&
        !drawsOnPanel(event.toolName)
      ) {
        const phase = event.type === 'tool_execution_start' ? 'start' : 'end';
        const label = toolLabel(
          event.toolName,
          event.type === 'tool_execution_start' ? event.args : undefined,
          this.#words(),
        );
        this.#emit({ type: 'tool', turnId, phase, name: event.toolName, ...(phase === 'start' ? { label } : {}) });
      } else if (event.type === 'message_start' && event.message.role === 'assistant') {
        this.#breakBeforeNext = this.#saidSomething;
      } else if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
        const delta = event.assistantMessageEvent.delta;
        if (!delta) return;
        const text = this.#breakBeforeNext ? `\n\n${delta}` : delta;
        this.#breakBeforeNext = false;
        this.#saidSomething = true;
        this.#emit({ type: 'text-delta', turnId, text });
      } else if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_end') {
        if (this.#saidSomething) this.#emit({ type: 'text-end', turnId });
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
    const agent = this.#agent;
    const last = agent?.state.messages.at(-1);
    const stopReason = last && last.role === 'assistant' ? last.stopReason : undefined;
    // Words said during the turn came as it stopped: it goes on with them, still in this turn.
    if (agent?.hasQueuedMessages() && stopReason !== 'error' && stopReason !== 'aborted') {
      this.#breakBeforeNext = this.#saidSomething;
      void agent.continue().then(
        () => this.#finish(turnId),
        (error: unknown) => this.#fail(turnId, error),
      );
      return;
    }
    this.#turnId = null;
    if (stopReason === 'error') {
      const errorMessage = last && last.role === 'assistant' ? (last.errorMessage ?? '') : '';
      console.error(`[jarvis] pi turn ${turnId} in ${this.#context.conversationId} failed: ${errorMessage}`);
      const [kind, message] = errorNotice(errorMessage, this.#words());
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
    this.#notice('failed', this.#words().notice.piError);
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

  /** Which model answers and how full its context is, from the usage of its last answer. */
  #status(model: Model<Api>, usage: Usage | undefined): void {
    this.#emit({
      type: 'status',
      model: { id: piModelId(model), name: model.name },
      context: contextUse(usage, model.contextWindow),
    });
  }

  #emit(event: HarnessEvent): void {
    if (!this.#closed) this.#context.emit(event);
  }

  /** The owner's words in the language they picked. */
  #words(): Words {
    return wordsFor(this.#context.language());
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

/** The usage of the last answer in the kept talk, if any. */
function lastUsage(messages: readonly AgentMessage[]): Usage | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message && message.role === 'assistant') return message.usage;
  }
  return undefined;
}

/** The tokens the last answer was given (what the conversation takes up now) against the model's window. */
export function contextUse(usage: Usage | undefined, size: number): ContextUse | null {
  if (!(size > 0)) return null;
  const used = usage ? usage.input + usage.cacheRead + usage.cacheWrite + usage.output : 0;
  return { used, size, percent: Math.min(100, Math.round((used / size) * 100)) };
}

/** What the person is told when the model's answer ends on an error, in plain words. */
export function errorNotice(errorMessage: string, w: Words): [NoticeKind, string] {
  if (
    /api[ _-]?key|not configured|unauthori[sz]ed|authenticat|\b401\b|\b403\b|credential|no auth/i.test(errorMessage)
  ) {
    return ['sign-in', w.notice.noKey];
  }
  if (/rate.?limit|\b429\b|quota|billing|credit|overloaded|\b529\b/i.test(errorMessage)) {
    return ['limit', w.notice.modelLimit];
  }
  return ['failed', w.notice.modelError];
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
