import { randomUUID } from 'node:crypto';

import { Agent, type AgentMessage, type AgentTool, type ThinkingLevel } from '@earendil-works/pi-agent-core';
import type { Api, ImageContent, Model, Models, Usage } from '@earendil-works/pi-ai';
import type { PromptImage } from '@meow/shared/images.ts';

import { type AlwaysContext, type AlwaysLoaded, alwaysWarning } from '../always.ts';
import { type Asking, type Verdict } from '../control/control.ts';
import type { ElicitationAsker } from '../elicitation.ts';
import type { ContextUse, NoticeKind } from '../events.ts';
import { type Extensions, fingerprint } from '../extensions.ts';
import type { HarnessContext, HarnessEvent, HarnessSession, ModelChoice } from '../harness.ts';
import { languageInstruction } from '../instructions.ts';
import type { OwnerServers } from '../owner-servers.ts';
import { drawsOnPanel, toolLabel } from '../tool-labels.ts';
import { type Words, wordsFor } from '../words/index.ts';
import { readSkillTool, skillsInstructions } from './skills.ts';
import { connectMcpTools, type McpTools } from './tools.ts';

const NO_EXTENSIONS: Extensions = { mcpServers: [], plugins: [], skills: [] };

export interface TranscriptStore {
  loadTranscript(id: string): unknown[] | null;
  saveTranscript(id: string, messages: unknown[]): void;
}

export interface PiOptions {
  models: Models;
  model: Model<Api>;
  choices?: readonly PiModelChoice[];
  thinkingLevel?: ThinkingLevel;
  instructions: string;
  always?: AlwaysContext;
  transcripts: TranscriptStore;
  actionTimeoutMs: number;
  fetch?: typeof fetch;
  stopTimeoutMs?: number;
  extensions?: { extensions(): Extensions };
  control?: { decide(token: string, toolName: string, input: unknown, asking: Asking): Promise<Verdict> };
  owners?: Pick<OwnerServers, 'tools' | 'instructions' | 'failed' | 'call' | 'find'>;
  openUrl?: (url: string) => Promise<boolean>;
}

export interface PiModelChoice extends ModelChoice {
  model: Model<Api>;
}

export function piModelId(model: Model<Api>): string {
  return `${model.provider}/${model.id}`;
}

export const ASK_OWNER_TOOL = 'ask_owner';
const MAX_OPTIONS = 4;

export const COMPACT_ASK =
  "Summarize the conversation so far so it can go on from the summary alone: what the user wants, what was decided, what was done and what came of it, open questions, and what comes next. Keep names, numbers, paths and the user's own words where they matter. Write only the summary.";
export const COMPACTED = 'The conversation so far was compacted into this summary:';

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
  #extensionsSeen = '';
  #picked: string | null;
  #built: string | null = null;
  #builtLanguage: string | null = null;
  #carried: AgentMessage[] | null = null;
  #turnId: string | null = null;
  #compacting: Promise<boolean> | null = null;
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

  get modelPending(): boolean {
    return this.#picked !== this.#built;
  }

  #model(): Model<Api> {
    return this.#options.choices?.find((choice) => choice.id === this.#picked)?.model ?? this.#options.model;
  }

  async send(turnId: string, text: string, images: readonly PromptImage[] = []): Promise<void> {
    await this.#compacting;
    if (
      this.#agent &&
      (this.#tools?.provisional ||
        this.#extensionsChanged() ||
        this.#picked !== this.#built ||
        this.#told() !== this.#builtLanguage)
    ) {
      await this.#rebuild();
    }
    const agent = await this.#ensureAgent();
    this.#turnId = turnId;
    this.#saidSomething = false;
    this.#breakBeforeNext = false;
    void agent.prompt(text, piImages(images)).then(
      () => this.#finish(turnId),
      (error: unknown) => this.#fail(turnId, error),
    );
  }

  compact(): Promise<boolean> {
    if (this.#closed || this.#turnId !== null) return Promise.resolve(false);
    this.#compacting ??= this.#summarize().finally(() => {
      this.#compacting = null;
    });
    return this.#compacting;
  }

  async #summarize(): Promise<boolean> {
    const agent = await this.#ensureAgent();
    const messages = agent.state.messages;
    if (!messages.some((message) => message.role !== 'system')) return false;
    const model = agent.state.model;
    const reply = await this.#options.models.completeSimple(model, {
      messages: [
        ...(await agent.convertToLlm(messages)),
        { role: 'user', content: COMPACT_ASK, timestamp: Date.now() },
      ],
    });
    const summary = reply.content
      .flatMap((part) => (part.type === 'text' ? [part.text] : []))
      .join('')
      .trim();
    if (this.#closed || this.#turnId !== null || reply.stopReason !== 'stop' || !summary) return false;
    agent.state.messages = [
      ...messages.filter((message) => message.role === 'system'),
      { role: 'user', content: `${COMPACTED}\n\n${summary}`, timestamp: Date.now() },
    ];
    this.#save();
    this.#emit({ type: 'status', model: { id: piModelId(model), name: model.name }, context: null });
    return true;
  }

  async add(turnId: string, text: string, images: readonly PromptImage[] = []): Promise<boolean> {
    const agent = this.#agent;
    if (this.#closed || !agent || this.#turnId !== turnId) return false;
    const content =
      images.length === 0 ? text : [...piImages(images), ...(text === '' ? [] : [{ type: 'text' as const, text }])];
    agent.steer({ role: 'user', content, timestamp: Date.now() });
    return true;
  }

  async abort(): Promise<void> {
    const turnId = this.#turnId;
    if (!turnId) return;
    this.#turnId = null;
    const agent = this.#agent;
    if (agent) {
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
  }

  #extensionsChanged(): boolean {
    const extensions = this.#options.extensions?.extensions() ?? NO_EXTENSIONS;
    return this.#fingerprint(extensions) !== this.#extensionsSeen;
  }

  #fingerprint(extensions: Extensions): string {
    return fingerprint(extensions) + (this.#options.always?.fingerprint() ?? '');
  }

  #unread = '';

  #told(): string {
    return languageInstruction(this.#context.language(), this.#context.assistant?.());
  }

  async #always(): Promise<string> {
    const always = this.#options.always;
    if (!always) return '';
    const loaded = await always.load(this.#context.conversationId).catch((error: unknown): AlwaysLoaded => ({
      text: '',
      failed: [{ why: { kind: 'error', message: String(error) } }],
    }));
    const unread = loaded.failed.length > 0 ? JSON.stringify(loaded.failed) : '';
    if (unread && unread !== this.#unread) this.#notice('warning', alwaysWarning(loaded.failed, this.#words()));
    this.#unread = unread;
    return [always.soul(), loaded.text]
      .filter(Boolean)
      .map((part) => `\n\n${part}`)
      .join('');
  }

  async #rebuild(): Promise<void> {
    const agent = this.#agent;
    if (agent && !(await within(agent.waitForIdle(), this.#options.stopTimeoutMs ?? 10_000))) {
      this.#notice('failed', this.#words().notice.stillStopping);
      throw new Error('Pi is still stopping the last turn');
    }
    const listChanged = this.#extensionsChanged();
    this.#carried = agent ? restored(agent.state.messages) : null;
    this.#save();
    this.#agent = null;
    if (this.#tools && (this.#tools.provisional || listChanged)) {
      await this.#tools.close().catch(() => undefined);
      this.#tools = null;
    }
  }

  async #ensureAgent(): Promise<Agent> {
    if (this.#agent) return this.#agent;
    const options = this.#options;
    if (!this.#tools) {
      try {
        this.#tools = await connectMcpTools({
          url: this.#context.mcp.url,
          token: this.#context.mcp.token,
          timeoutMs: (this.#context.actionTimeoutMs ?? options.actionTimeoutMs) + 60_000,
          fetch: options.fetch,
          ...(options.owners ? { owners: options.owners, asker: this.#asker() } : {}),
        });
        if (this.#tools.failed.length > 0) {
          this.#notice('failed', this.#words().notice.serversFailed(this.#tools.failed));
        }
      } catch (error) {
        this.#notice('failed', this.#words().notice.noTools);
        throw error;
      }
    }
    const extensions = options.extensions?.extensions() ?? NO_EXTENSIONS;
    this.#extensionsSeen = this.#fingerprint(extensions);
    if (this.#closed) throw new Error('Pi session closed');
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
          `${this.#context.instructions ?? options.instructions}\n\n${told}` +
          always +
          jarvisInstructions(this.#tools.instructions) +
          skillsInstructions(allSkills),
        model,
        ...(options.thinkingLevel ? { thinkingLevel: options.thinkingLevel } : {}),
        tools: [...this.#tools.tools, ...skills, this.#askOwnerTool()],
        messages,
      },
      beforeToolCall: async ({ toolCall, args }) => {
        const verdict = await this.#control(toolCall.name, args);
        return verdict.allowed ? undefined : { block: true, reason: verdict.reason };
      },
      streamFn: options.models.streamSimple.bind(options.models),
      sessionId: this.resumeId,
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

  #control(toolName: string, input: unknown): Promise<Verdict> {
    const control = this.#options.control;
    if (!toolName.startsWith('mcp__') || !control) return Promise.resolve({ allowed: true });
    const owned = this.#options.owners?.find(toolName.slice('mcp__'.length));
    const named = owned ? `mcp__${owned.server}__${owned.tool}` : toolName;
    return control.decide(this.#context.mcp.token, named, input, {
      action: (request) => this.#context.action(request),
      words: () => this.#words(),
    });
  }

  #asker(): ElicitationAsker {
    return {
      action: (request) => this.#context.action(request),
      ...(this.#context.actionForm ? { actionForm: this.#context.actionForm } : {}),
      words: () => this.#words(),
      notice: (kind, message) => this.#notice(kind, message),
      ...(this.#options.openUrl ? { openUrl: this.#options.openUrl } : {}),
    };
  }

  #askOwnerTool(): AgentTool {
    return {
      name: ASK_OWNER_TOOL,
      label: 'Ask the user',
      description: `Asks the user to pick one of the options on the screen. Give 2 to ${MAX_OPTIONS} short options. Returns the words of the option picked, or "No answer" when there is none.`,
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
        const choice = await this.#context.action({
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
    if (this.#turnId !== turnId) return;
    const agent = this.#agent;
    const last = agent?.state.messages.at(-1);
    const stopReason = last && last.role === 'assistant' ? last.stopReason : undefined;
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

  #words(): Words {
    return wordsFor(this.#context.language());
  }

  #notice(kind: NoticeKind, message: string): void {
    this.#emit({ type: 'notice', kind, message });
  }
}

function kept(messages: readonly AgentMessage[]): unknown[] {
  return messages.filter((message) => message.role !== 'system');
}

function restored(messages: unknown[] | null): AgentMessage[] {
  if (!messages) return [];
  return (messages as AgentMessage[]).filter(
    (message) => message && typeof message === 'object' && 'role' in message && message.role !== 'system',
  );
}

function lastUsage(messages: readonly AgentMessage[]): Usage | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message && message.role === 'assistant') return message.usage;
  }
  return undefined;
}

export function contextUse(usage: Usage | undefined, size: number): ContextUse | null {
  if (!(size > 0)) return null;
  const used = usage ? usage.input + usage.cacheRead + usage.cacheWrite + usage.output : 0;
  return { used, size, percent: Math.min(100, Math.round((used / size) * 100)) };
}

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

function jarvisInstructions(text: string): string {
  if (!text) return '';
  return `\n\nWhat each MCP server's tools are for (named mcp__<server>__<tool> here):\n${text}`;
}

function piImages(images: readonly PromptImage[]): ImageContent[] {
  return images.map((image) => ({ type: 'image', data: image.data, mimeType: image.type }));
}
