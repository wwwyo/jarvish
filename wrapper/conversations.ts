import { randomBytes, randomUUID } from 'node:crypto';

import type { Effort } from '../src/effort.ts';
import type { UiBlock } from '../src/ui/blocks.ts';
import { type FormValues, formValues, pickedByWords, pickOption, spokenQuestion } from './answers.ts';
import { AssistantNames } from './assistant.ts';
import type {
  AskClosedBy,
  AskRequest,
  ContextDetail,
  JarvisEvent,
  LiveEvent,
  StoredEvent,
  TurnFrom,
} from './events.ts';
import type { Harness, HarnessEvent, HarnessSession, ModelChoice } from './harness.ts';
import type { AnswerReader } from './jev.ts';
import { PlainReplies } from './plain-text.ts';
import { shortWords } from './short-words.ts';
import type { Store } from './store.ts';
import type { Traces } from './telemetry.ts';
import { type PanelTiming, TurnTimings } from './timings.ts';
import { type Words, wordsFor } from './words/index.ts';
import { WORK_ASK_TIMEOUT_MS } from './work.ts';

const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const REPLY_TO_ANSWER_MS = 120_000;
const REPORT_RETRY_MS = 1_000;

export function isConversationId(id: string): boolean {
  return CONVERSATION_ID.test(id);
}

export interface ConversationsOptions {
  store: Store;
  harness: Harness;
  mcpUrl: string;
  askTimeoutMs?: number;
  readAnswer?: AnswerReader;
  traces?: Traces | null;
  memoryLog?: { observe(conversationId: string, event: JarvisEvent): void };
  idleMinutes?: () => number;
  now?: () => number;
}

interface OpenAsk {
  turnId: string | null;
  work?: string;
  request: AskRequest;
  same: string;
  answer: Promise<Answered>;
  order: number;
  settle(choice: string | null, by: AskClosedBy, heard?: string, values?: FormValues): boolean;
}

export interface Answered {
  choice: string | null;
  values?: FormValues;
}

export type SendResult =
  | { turnId: string; seq: number; added?: true }
  | { answered: string; choice: string }
  | { closed: string }
  | { duplicate: true }
  | { ignored: true };

interface Live {
  session: HarnessSession;
  tools: number;
  mcpToken: string;
  turnId: string | null;
  asks: Map<string, OpenAsk>;
  clearAfter: string | null;
  clearOwed: boolean;
  said: string | null;
  reacted: string | null;
}

type Listener = (event: StoredEvent | LiveEvent) => void;

export interface ModelChoices {
  choices: readonly ModelChoice[];
  defaultLabel: string;
  selected: string | null;
  efforts: readonly Effort[];
  effort: Effort | null;
  pending: boolean;
}

export class Conversations {
  readonly #store: Store;
  readonly #names: AssistantNames;
  readonly #harness: Harness;
  readonly #mcpUrl: string;
  readonly #askTimeoutMs: number;
  readonly #readAnswer: AnswerReader | undefined;
  readonly #live = new Map<string, Promise<Live>>();
  readonly #lives = new Map<string, Live>();
  readonly #byMcpToken = new Map<string, string>();
  #closed = false;
  readonly #workTokens = new Map<string, { conversationId: string; workId: string }>();
  readonly #workAsks = new Map<string, Map<string, OpenAsk>>();
  #asked = 0;
  readonly #listeners = new Map<string, Set<Listener>>();
  readonly #queues = new Map<string, Promise<unknown>>();
  readonly #tidied = new Set<string>();
  readonly #shown = new Map<string, Shown>();
  readonly #turnWindows = new Map<string, { turnId: string; window: string }>();
  readonly #statuses = new Map<string, string>();
  readonly #notices = new Map<string, Map<string, StoredEvent>>();
  #tools = 0;
  readonly #timings: TurnTimings;
  readonly #memoryLog: ConversationsOptions['memoryLog'];
  readonly #idleMinutes: () => number;
  readonly #now: () => number;

  constructor(options: ConversationsOptions) {
    this.#store = options.store;
    this.#names = new AssistantNames(options.store);
    this.#harness = options.harness;
    this.#mcpUrl = options.mcpUrl;
    this.#askTimeoutMs = options.askTimeoutMs ?? 120_000;
    this.#readAnswer = options.readAnswer;
    this.#timings = new TurnTimings({ traces: options.traces ?? null, harness: options.harness.name });
    this.#memoryLog = options.memoryLog;
    this.#idleMinutes = options.idleMinutes ?? (() => 0);
    this.#now = options.now ?? Date.now;
  }

  send(conversationId: string, text: string, key: string, from: { voice?: boolean } = {}): Promise<SendResult> {
    if (!this.#store.takeMessage(conversationId, key)) return Promise.resolve({ duplicate: true });
    const received = this.#timings.now();
    return this.#enqueue(conversationId, async (): Promise<SendResult> => {
      let taken = false;
      try {
        if (from.voice && this.#ignored(conversationId, text)) {
          taken = true;
          return { ignored: true };
        }
        await this.#clearIfIdle(conversationId);
        let live = await this.#ensureLive(conversationId);
        const open = this.#newestAsk(conversationId, live);
        if (open) {
          const answer = await this.#answerWithWords(conversationId, live, open[0], open[1], text);
          if (answer) {
            taken = true;
            return answer;
          }
        }
        if (live.turnId && live.clearAfter !== live.turnId && live.session.add) {
          const turnId = live.turnId;
          if (await live.session.add(turnId, text).catch(() => false)) {
            taken = true;
            const { seq } = this.#append(conversationId, { type: 'turn-add', turnId, text });
            return { turnId, seq, added: true };
          }
        }
        if (live.turnId) await this.#stop(conversationId, live);
        const begun = await this.#begin(conversationId, live, text, received);
        taken = begun.handed;
        return { turnId: begun.turnId, seq: begun.seq };
      } finally {
        if (!taken) this.#store.releaseMessage(conversationId, key);
      }
    });
  }

  async report(conversationId: string, from: TurnFrom, text: string, wanted: () => boolean): Promise<boolean> {
    for (;;) {
      const told = await this.#enqueue(conversationId, () => this.#reportNow(conversationId, from, text, wanted));
      if (told !== 'later') return told === 'told';
      await new Promise((done) => setTimeout(done, REPORT_RETRY_MS));
    }
  }

  async #reportNow(
    conversationId: string,
    from: TurnFrom,
    text: string,
    wanted: () => boolean,
  ): Promise<'told' | 'later' | 'unwanted'> {
    if (this.#closed) throw new Error('Jarvis is closing.');
    if (!wanted()) return 'unwanted';
    const live = await this.#ensureLive(conversationId);
    const turnId = live.turnId;
    if (turnId === null) {
      const { handed } = await this.#begin(conversationId, live, text, this.#timings.now(), from);
      if (!handed) throw new Error('The conversation did not take the report.');
      return 'told';
    }
    if (live.clearAfter === turnId || !(await live.session.add?.(turnId, text).catch(() => false))) return 'later';
    this.#append(conversationId, { type: 'turn-add', turnId, text, ...from });
    return 'told';
  }

  async #begin(
    conversationId: string,
    from: Live,
    text: string,
    received: number,
    source?: TurnFrom,
  ): Promise<{ turnId: string; seq: number; handed: boolean }> {
    let live = from;
    if (live.clearAfter !== null || live.clearOwed) {
      await this.#clearNow(conversationId);
      live = await this.#ensureLive(conversationId);
    }
    if (live.tools !== this.#tools) live = await this.#restart(conversationId, live);
    const turnId = randomUUID();
    live.turnId = turnId;
    const { seq } = this.#append(conversationId, {
      type: 'turn-start',
      turnId,
      text,
      ...source,
    });
    this.#timings.start(turnId, conversationId, received, live.session.running === false);
    try {
      await live.session.send(turnId, text);
      this.#timings.handed(turnId, live.session.resumeId);
      this.#store.setHarnessSession(conversationId, this.#harness.name, live.session.resumeId);
      return { turnId, seq, handed: true };
    } catch (error) {
      this.#failTurn(conversationId, live, turnId, error);
      return { turnId, seq, handed: false };
    }
  }

  note(conversationId: string, event: JarvisEvent): void {
    this.#store.ensureConversation(conversationId, this.#harness.name);
    if (event.type === 'work-end') {
      for (const ask of this.#asksOfWork(conversationId, event.workId)) ask.settle(null, 'abort');
    }
    this.#append(conversationId, event);
  }

  workToken(conversationId: string, workId: string): string {
    const token = randomBytes(32).toString('base64url');
    this.#workTokens.set(token, { conversationId, workId });
    return token;
  }

  forgetWorkToken(token: string): void {
    this.#workTokens.delete(token);
  }

  workForMcpToken(token: string): { conversationId: string; workId: string } | null {
    return this.#workTokens.get(token) ?? null;
  }

  askForWork(conversationId: string, workId: string, request: AskRequest): Promise<Answered> {
    const working = [...this.#workTokens.values()].some((it) => it.workId === workId);
    if (this.#closed || !working) return Promise.resolve({ choice: null });
    let asks = this.#workAsks.get(conversationId);
    if (!asks) {
      asks = new Map();
      this.#workAsks.set(conversationId, asks);
    }
    this.#store.ensureConversation(conversationId, this.#harness.name);
    return this.#ask(conversationId, asks, null, request, workId);
  }

  #asksOfWork(conversationId: string, workId: string): OpenAsk[] {
    return [...(this.#workAsks.get(conversationId)?.values() ?? [])].filter((ask) => ask.work === workId);
  }

  #asking(conversationId: string, live: Live | undefined): boolean {
    return (live?.asks.size ?? 0) > 0 || (this.#workAsks.get(conversationId)?.size ?? 0) > 0;
  }

  async abort(conversationId: string): Promise<void> {
    const live = await this.#live.get(conversationId)?.catch(() => null);
    if (live?.turnId) await this.#stop(conversationId, live);
    if (live && live.clearAfter !== null) await this.#owe(conversationId, live);
  }

  warm(conversationId: string): void {
    void this.#enqueue(conversationId, async () => {
      await this.#clearIfIdle(conversationId);
      let live = await this.#ensureLive(conversationId, true);
      if (live.turnId || live.clearAfter !== null || live.clearOwed) return;
      if (live.tools !== this.#tools) live = await this.#restart(conversationId, live, true);
      live.session.warm?.();
    }).catch(() => undefined);
  }

  panelTiming(timing: PanelTiming): void {
    this.#timings.panel(timing);
  }

  clear(conversationId: string): Promise<void> {
    return this.#enqueue(conversationId, () => this.#clearNow(conversationId));
  }

  async clearAfterTurn(conversationId: string): Promise<void> {
    const live = await this.#live.get(conversationId)?.catch(() => null);
    if (live?.turnId) live.clearAfter = live.turnId;
    else await this.clear(conversationId);
  }

  #owe(conversationId: string, live: Live): Promise<void> {
    live.clearAfter = null;
    live.clearOwed = true;
    return this.#enqueue(conversationId, async () => {
      if (live.clearOwed) await this.#clearNow(conversationId);
    });
  }

  #ignored(conversationId: string, text: string): boolean {
    const kind = shortWords(text);
    if (kind === null) return false;
    if (this.#asking(conversationId, this.#lives.get(conversationId))) return false;
    if (kind === 'noise') return true;
    const last = this.#store.lastEvent(conversationId, ['turn-start', 'turn-add', 'turn-end', 'cleared']);
    return last?.type !== 'turn-end' || this.#now() - Date.parse(last.at) > REPLY_TO_ANSWER_MS;
  }

  async #clearIfIdle(conversationId: string): Promise<void> {
    const minutes = this.#idleMinutes();
    if (minutes <= 0) return;
    const live = this.#lives.get(conversationId);
    if (this.#asking(conversationId, live)) return;
    if (live && (live.turnId || live.clearAfter !== null || live.clearOwed)) return;
    if (this.#store.harnessSessionFor(conversationId, this.#harness.name) === null) return;
    const last = this.#store.lastEvent(conversationId);
    if (last === null || this.#now() - Date.parse(last.at) < minutes * 60_000) return;
    await this.#clearNow(conversationId);
  }

  async #clearNow(conversationId: string): Promise<void> {
    this.#store.ensureConversation(conversationId, this.#harness.name);
    const live = await this.#live.get(conversationId)?.catch(() => null);
    if (live) {
      live.clearAfter = null;
      live.clearOwed = false;
      if (live.turnId) await this.#stop(conversationId, live);
      this.#closeAsks(live, 'abort');
      if (this.#lives.get(conversationId) === live) this.#lives.delete(conversationId);
      this.#live.delete(conversationId);
      this.#byMcpToken.delete(live.mcpToken);
      await live.session.close().catch(() => undefined);
    }
    for (const ask of Array.from(this.#workAsks.get(conversationId)?.values() ?? [])) ask.settle(null, 'abort');
    this.#store.forgetHarnessSessions(conversationId);
    this.#statuses.delete(conversationId);
    this.#notices.delete(conversationId);
    this.#append(conversationId, { type: 'cleared' });
  }

  async contextDetail(conversationId: string): Promise<ContextDetail | null> {
    const live = await this.#live.get(conversationId)?.catch(() => null);
    return (await live?.session.contextDetail?.().catch(() => null)) ?? null;
  }

  async answer(
    conversationId: string,
    askId: string,
    choice: string,
    values?: Record<string, unknown>,
  ): Promise<boolean> {
    const live = await this.#live.get(conversationId)?.catch(() => null);
    const ask = this.#workAsks.get(conversationId)?.get(askId) ?? live?.asks.get(askId);
    if (!ask?.request.options.some((option) => option.id === choice)) return false;
    const sent = formValues(ask.request, choice, values);
    if (sent === null) return false;
    return ask.settle(choice, 'person', undefined, ask.request.fields?.length ? sent : undefined);
  }

  follow(conversationId: string, afterSeq: number, listener: Listener): () => void {
    let set = this.#listeners.get(conversationId);
    if (!set) {
      set = new Set();
      this.#listeners.set(conversationId, set);
    }
    let last = afterSeq;
    const forward: Listener = (event) => {
      if (!('seq' in event)) return listener(event);
      if (event.seq <= last) return;
      last = event.seq;
      listener(event);
    };
    this.#closeLeftOpen(conversationId);
    set.add(forward);
    for (const event of this.#store.events(conversationId, afterSeq)) forward(event);
    return () => set.delete(forward);
  }

  broadcast(conversationId: string, event: LiveEvent): number {
    const listeners = [...(this.#listeners.get(conversationId) ?? [])];
    for (const listener of listeners) listener(event);
    return listeners.length;
  }

  models(conversationId: string): ModelChoices {
    return {
      choices: this.#harness.models ?? [],
      defaultLabel: this.#harness.defaultModelLabel?.(this.words()) ?? this.words().model.default,
      selected: this.#pickedModel(conversationId),
      efforts: this.#efforts(conversationId),
      effort: this.#pickedEffort(conversationId),
      pending:
        this.#lives.get(conversationId)?.session?.modelPending === true ||
        this.#lives.get(conversationId)?.session?.effortPending === true,
    };
  }

  setModel(conversationId: string, model: string | null): Promise<boolean> {
    if (model !== null && !(this.#harness.models ?? []).some((choice) => choice.id === model)) {
      return Promise.resolve(false);
    }
    return this.#enqueue(conversationId, async () => {
      this.#store.ensureConversation(conversationId, this.#harness.name);
      this.#store.setModel(conversationId, this.#harness.name, model);
      const live = await this.#live.get(conversationId)?.catch(() => null);
      live?.session.setModel?.(model);
      live?.session.setEffort?.(this.#pickedEffort(conversationId));
      return true;
    });
  }

  offersEffort(): boolean {
    return this.#harness.efforts !== undefined;
  }

  setEffort(conversationId: string, effort: Effort | null): Promise<boolean> {
    if (effort !== null && !this.#efforts(conversationId).includes(effort)) return Promise.resolve(false);
    return this.#enqueue(conversationId, async () => {
      this.#store.ensureConversation(conversationId, this.#harness.name);
      this.#store.setEffort(conversationId, this.#harness.name, effort);
      const live = await this.#live.get(conversationId)?.catch(() => null);
      live?.session.setEffort?.(effort);
      return true;
    });
  }

  words(): Words {
    return wordsFor(this.#store.language());
  }

  #pickedModel(conversationId: string): string | null {
    const model = this.#store.modelFor(conversationId, this.#harness.name);
    return model !== null && (this.#harness.models ?? []).some((choice) => choice.id === model) ? model : null;
  }

  #efforts(conversationId: string): readonly Effort[] {
    return this.#harness.efforts?.(this.#pickedModel(conversationId)) ?? [];
  }

  #pickedEffort(conversationId: string): Effort | null {
    const effort = this.#store.effortFor(conversationId, this.#harness.name);
    return effort !== null && this.#efforts(conversationId).includes(effort) ? effort : null;
  }

  visualTitle(conversationId: string, visualId: string): string | null {
    return this.#shownIn(conversationId).visuals.get(visualId)?.title ?? null;
  }

  visualWindow(conversationId: string, visualId: string): string | null {
    return this.#shownIn(conversationId).visuals.get(visualId)?.window ?? null;
  }

  windows(conversationId: string): WindowView[] {
    return [...this.#shownIn(conversationId).windows].map(([window, placed]) => {
      const pieces = placed.map(({ piece }) => piece);
      return { window, title: windowTitle(pieces), pieces };
    });
  }

  move(conversationId: string, from: string, to: string, piece?: number): boolean {
    this.#append(conversationId, { type: 'moved', from, to, ...(piece === undefined ? {} : { piece }) });
    const last = this.#turnWindows.get(conversationId);
    const emptied = !this.windowOpen(conversationId, from);
    if (emptied && last?.window === from) this.#turnWindows.set(conversationId, { ...last, window: to });
    return emptied;
  }

  windowOpen(conversationId: string, window: string): boolean {
    return this.#shownIn(conversationId).windows.has(window);
  }

  turnWindow(conversationId: string, turnId: string | null): string | null {
    const last = this.#turnWindows.get(conversationId);
    return turnId !== null && last?.turnId === turnId ? last.window : null;
  }

  closeWindow(conversationId: string, window: string): string[] {
    const closed = [...this.#shownIn(conversationId).visuals]
      .filter(([, visual]) => visual.window === window)
      .map(([visualId]) => visualId);
    this.#append(conversationId, { type: 'window-closed', window });
    const last = this.#turnWindows.get(conversationId);
    if (last?.window === window) this.#turnWindows.delete(conversationId);
    return closed;
  }

  listedWindows(conversationId: string): ListedWindow[] {
    const shown = this.#shownIn(conversationId);
    return [...shown.listed]
      .flatMap(([window, listed]) => {
        const open = shown.windows.get(window) ?? [];
        const pieces = (open.length > 0 ? open : listed.kept).map(({ piece }) => piece);
        if (pieces.length === 0) return [];
        const kind = pieces.some((piece) => piece.kind === 'visual') ? 'visual' : 'ui';
        return [{ window, title: windowTitle(pieces), kind, open: open.length > 0, seq: listed.seq }] as const;
      })
      .toSorted((a, b) => b.seq - a.seq)
      .map(({ seq: _seq, ...view }) => view);
  }

  reopenWindow(conversationId: string, window: string): boolean {
    const shown = this.#shownIn(conversationId);
    const listed = shown.listed.get(window);
    if (!listed) return false;
    if ((shown.windows.get(window)?.length ?? 0) > 0) return true;
    if (listed.kept.length === 0) return false;
    const replay = listed.kept.map(({ piece, html }): JarvisEvent =>
      piece.kind === 'ui'
        ? { type: 'ui', turnId: null, blocks: piece.blocks, window }
        : { type: 'visual', turnId: null, visualId: piece.visualId, title: piece.title, html: html ?? '', window },
    );
    for (const stored of this.#store.appendAll(conversationId, replay)) this.#took(conversationId, stored);
    return true;
  }

  deleteWindow(conversationId: string, window: string): { closed: string[]; wasOpen: boolean } | null {
    if (!this.#shownIn(conversationId).listed.has(window)) return null;
    const wasOpen = this.windowOpen(conversationId, window);
    const closed = wasOpen ? this.closeWindow(conversationId, window) : [];
    this.#append(conversationId, { type: 'window-deleted', window });
    return { closed, wasOpen };
  }

  #shownIn(conversationId: string): Shown {
    let shown = this.#shown.get(conversationId);
    if (!shown) {
      shown = { visuals: new Map(), windows: new Map(), listed: new Map() };
      for (const event of this.#store.events(conversationId, 0)) track(shown, event);
      this.#shown.set(conversationId, shown);
    }
    return shown;
  }

  conversationForMcpToken(token: string): string | null {
    return this.#byMcpToken.get(token) ?? null;
  }

  async emitFromTool(conversationId: string, make: (turnId: string | null) => JarvisEvent): Promise<void> {
    const live = await this.#live.get(conversationId);
    this.#append(conversationId, make(live?.turnId ?? null));
  }

  async askFromTool(conversationId: string, request: AskRequest): Promise<string | null> {
    return (await this.askFormFromTool(conversationId, request)).choice;
  }

  async askFormFromTool(
    conversationId: string,
    request: AskRequest,
  ): Promise<{ choice: string | null; values: FormValues }> {
    const live = await this.#live.get(conversationId)?.catch(() => null);
    if (!live) return { choice: null, values: {} };
    const { choice, values } = await this.#ask(conversationId, live.asks, live.turnId, request);
    return { choice, values: values ?? {} };
  }

  async react(conversationId: string, emoji: string): Promise<boolean> {
    const live = await this.#live.get(conversationId);
    const turnId = live?.turnId ?? null;
    if (turnId === null) return false;
    this.#append(conversationId, { type: 'reaction', turnId, emoji });
    if (live) live.reacted = turnId;
    return true;
  }

  async saidInTurn(conversationId: string): Promise<boolean> {
    const live = await this.#live.get(conversationId)?.catch(() => null);
    if (!live?.turnId) return true;
    return live.said === live.turnId;
  }

  async muteAfterTurn(conversationId: string): Promise<number> {
    const live = await this.#live.get(conversationId)?.catch(() => null);
    return this.broadcast(conversationId, { type: 'mute', turnId: live?.turnId ?? null });
  }

  refreshTools(): void {
    this.#tools += 1;
  }

  async close(): Promise<void> {
    this.#closed = true;
    for (const asks of this.#workAsks.values()) for (const ask of Array.from(asks.values())) ask.settle(null, 'abort');
    const lives = await Promise.allSettled(this.#live.values());
    this.#live.clear();
    this.#byMcpToken.clear();
    await Promise.allSettled(
      lives.flatMap((result) => (result.status === 'fulfilled' ? [result.value.session.close()] : [])),
    );
  }

  #enqueue<T>(conversationId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(conversationId) ?? Promise.resolve();
    const next = previous.then(work, work);
    this.#queues.set(
      conversationId,
      next.catch(() => undefined),
    );
    return next;
  }

  #ensureLive(conversationId: string, quiet = false): Promise<Live> {
    const existing = this.#live.get(conversationId);
    if (existing) return existing;
    this.#closeLeftOpen(conversationId);
    const starting = this.#start(conversationId, quiet);
    this.#live.set(conversationId, starting);
    starting.catch(() => this.#live.delete(conversationId));
    return starting;
  }

  async #restart(conversationId: string, live: Live, quiet = false): Promise<Live> {
    if (this.#lives.get(conversationId) === live) {
      this.#live.delete(conversationId);
      this.#lives.delete(conversationId);
    }
    this.#byMcpToken.delete(live.mcpToken);
    await live.session.close().catch(() => undefined);
    return this.#ensureLive(conversationId, quiet);
  }

  async #start(conversationId: string, quiet: boolean): Promise<Live> {
    this.#store.ensureConversation(conversationId, this.#harness.name);
    const mcpToken = randomBytes(32).toString('base64url');
    const live: Live = {
      session: undefined as unknown as HarnessSession,
      tools: this.#tools,
      mcpToken,
      turnId: null,
      asks: new Map(),
      clearAfter: null,
      clearOwed: false,
      said: null,
      reacted: null,
    };
    this.#lives.set(conversationId, live);
    this.#byMcpToken.set(mcpToken, conversationId);
    const replies = new PlainReplies();
    try {
      live.session = await this.#harness.start({
        conversationId,
        resumeId: this.#store.harnessSessionFor(conversationId, this.#harness.name),
        model: this.#pickedModel(conversationId),
        effort: this.#pickedEffort(conversationId),
        language: () => this.#store.language(),
        assistant: () => this.#names.assistant(),
        mcp: { url: this.#mcpUrl, token: mcpToken },
        emit: (event) => {
          for (const plain of replies.pass(event)) this.#fromHarness(conversationId, live, plain);
        },
        ask: async (request) => (await this.#ask(conversationId, live.asks, live.turnId, request)).choice,
        askForm: (request) => this.#ask(conversationId, live.asks, live.turnId, request),
        measuring: () => this.#timings.on,
        timing: (turnId, timing) => this.#timings.harness(turnId, timing),
      });
    } catch (error) {
      this.#lives.delete(conversationId);
      this.#byMcpToken.delete(mcpToken);
      if (quiet) throw error;
      this.#append(conversationId, {
        type: 'notice',
        kind: 'failed',
        message: this.words().notice.couldNotStart,
      });
      throw error;
    }
    this.#store.setHarnessSession(conversationId, this.#harness.name, live.session.resumeId);
    return live;
  }

  #fromHarness(conversationId: string, live: Live, event: HarnessEvent): void {
    if ((event.type === 'text-delta' || event.type === 'text-end') && event.turnId === live.reacted) return;
    if (event.type === 'text-delta' && /\S/.test(event.text)) live.said = event.turnId;
    if (event.type === 'text-delta') this.#timings.words(event.turnId);
    else if (event.type === 'tool' && event.phase === 'start') this.#timings.step(event.turnId);
    if (event.type === 'turn-end') {
      if (event.turnId !== live.turnId) return;
      live.turnId = null;
      this.#closeAsks(live, 'abort');
      this.#store.setHarnessSession(conversationId, this.#harness.name, live.session.resumeId);
    }
    if (event.type === 'turn-end' && live.clearAfter === event.turnId) {
      this.#append(conversationId, event);
      void this.#owe(conversationId, live).catch((error) => console.error('[jarvis] could not clear:', error));
      return;
    }
    if (event.type === 'status') {
      const key = JSON.stringify([event.model, event.context]);
      if (this.#statuses.get(conversationId) === key) return;
      this.#statuses.set(conversationId, key);
    }
    this.#append(conversationId, event);
  }

  #ask(
    conversationId: string,
    asks: Map<string, OpenAsk>,
    turnId: string | null,
    request: AskRequest,
    work?: string,
  ): Promise<Answered> {
    const same = sameAsk(request);
    for (const open of asks.values()) {
      if (open.turnId === turnId && open.work === work && open.same === same) return open.answer;
    }
    const askId = randomUUID();
    let answered: (answer: Answered) => void = () => undefined;
    const answer = new Promise<Answered>((resolve) => {
      answered = resolve;
    });
    const timer = setTimeout(
      () => settle(null, 'timeout'),
      work === undefined ? this.#askTimeoutMs : WORK_ASK_TIMEOUT_MS,
    );
    const settle = (choice: string | null, by: AskClosedBy, heard?: string, values?: FormValues): boolean => {
      if (!asks.delete(askId)) return false;
      clearTimeout(timer);
      this.#append(conversationId, {
        type: 'ask-closed',
        askId,
        choice,
        by,
        ...(heard === undefined ? {} : { heard }),
      });
      answered(values ? { choice, values } : { choice });
      return true;
    };
    this.#asked += 1;
    const order = this.#asked;
    asks.set(askId, { turnId, request, same, answer, order, settle, ...(work === undefined ? {} : { work }) });
    this.#append(conversationId, {
      type: 'ask',
      turnId,
      askId,
      spoken: spokenQuestion(request, this.words()),
      ...request,
    });
    return answer;
  }

  #newestAsk(conversationId: string, live: Live): [string, OpenAsk] | null {
    const open = [...live.asks.entries(), ...(this.#workAsks.get(conversationId)?.entries() ?? [])];
    return open.toSorted(([, a], [, b]) => a.order - b.order).at(-1) ?? null;
  }

  async #answerWithWords(
    conversationId: string,
    live: Live,
    askId: string,
    ask: OpenAsk,
    words: string,
  ): Promise<SendResult | null> {
    let choice = pickOption(ask.request, words, this.#names.calls());
    if (choice === null && this.#readAnswer) choice = await this.#readAnswer(ask.request, words);
    if (choice !== null && !ask.request.options.some((option) => option.id === choice)) choice = null;
    if (choice !== null && !pickedByWords(ask.request, choice)) choice = null;
    if (choice === null) return null;
    return ask.settle(choice, 'person', words) ? { answered: askId, choice } : { closed: askId };
  }

  async #stop(conversationId: string, live: Live): Promise<void> {
    const turnId = live.turnId;
    const clearAfter = live.clearAfter;
    live.clearAfter = null;
    this.#closeAsks(live, 'abort');
    try {
      await live.session.abort();
    } finally {
      live.clearAfter = clearAfter;
      if (turnId && live.turnId === turnId) {
        live.turnId = null;
        this.#append(conversationId, { type: 'turn-end', turnId, reason: 'aborted' });
      }
    }
  }

  #failTurn(conversationId: string, live: Live, turnId: string, error: unknown): void {
    console.error(`[jarvis] turn ${turnId} in ${conversationId} failed:`, error);
    if (live.turnId !== turnId) return;
    live.turnId = null;
    this.#closeAsks(live, 'abort');
    this.#append(conversationId, { type: 'turn-end', turnId, reason: 'failed' });
  }

  #closeLeftOpen(conversationId: string): void {
    if (this.#tidied.has(conversationId)) return;
    this.#tidied.add(conversationId);
    if (this.#live.has(conversationId)) return;
    const asks = new Set<string>();
    let turnId: string | null = null;
    for (const event of this.#store.events(conversationId, 0)) {
      switch (event.type) {
        case 'ask':
          asks.add(event.askId);
          break;
        case 'ask-closed':
          asks.delete(event.askId);
          break;
        case 'turn-start':
          turnId = event.turnId;
          break;
        case 'turn-end':
          if (event.turnId === turnId) turnId = null;
          break;
        case 'cleared':
          asks.clear();
          turnId = null;
          break;
        default:
          break;
      }
    }
    const working = this.#workAsks.get(conversationId);
    for (const askId of asks) {
      if (!working?.has(askId)) this.#append(conversationId, { type: 'ask-closed', askId, choice: null, by: 'abort' });
    }
    if (turnId !== null) this.#append(conversationId, { type: 'turn-end', turnId, reason: 'aborted' });
  }

  #closeAsks(live: Live, by: 'abort'): void {
    // oxlint-disable-next-line unicorn/no-useless-spread -- Each one removes itself from the map while settling.
    for (const ask of [...live.asks.values()]) ask.settle(null, by);
  }

  #append(conversationId: string, event: JarvisEvent): StoredEvent {
    if (event.type === 'turn-start') this.#notices.delete(conversationId);
    if (event.type === 'turn-end') this.#timings.end(event.turnId, event.reason);
    const noticeKey = event.type === 'notice' ? JSON.stringify([event.kind, event.message, event.url ?? null]) : null;
    if (noticeKey !== null) {
      const shown = this.#notices.get(conversationId)?.get(noticeKey);
      if (shown) return shown;
    }
    const stored = this.#store.append(conversationId, event);
    if (noticeKey !== null) {
      const notices = this.#notices.get(conversationId) ?? new Map<string, StoredEvent>();
      notices.set(noticeKey, stored);
      this.#notices.set(conversationId, notices);
    }
    this.#took(conversationId, stored);
    return stored;
  }

  #took(conversationId: string, stored: StoredEvent): void {
    const shown = this.#shown.get(conversationId);
    if (shown) track(shown, stored);
    if ((stored.type === 'ui' || stored.type === 'visual') && stored.turnId !== null && stored.window) {
      this.#turnWindows.set(conversationId, { turnId: stored.turnId, window: stored.window });
    }
    for (const listener of this.#listeners.get(conversationId) ?? []) listener(stored);
    try {
      this.#memoryLog?.observe(conversationId, stored);
    } catch (error) {
      console.error('[jarvis] memory log:', (error as Error).message);
    }
  }
}

export type WindowPiece = { kind: 'ui'; blocks: UiBlock[] } | { kind: 'visual'; visualId: string; title: string };

export interface WindowView {
  window: string;
  title: string | null;
  pieces: WindowPiece[];
}

export interface ListedWindow {
  window: string;
  title: string | null;
  kind: 'ui' | 'visual';
  open: boolean;
}

interface Shown {
  visuals: Map<string, { title: string; window: string }>;
  windows: Map<string, Placed[]>;
  listed: Map<string, Listed>;
}

interface Placed {
  seq: number;
  piece: WindowPiece;
  html?: string;
}

interface Listed {
  seq: number;
  kept: Placed[];
}

function track(shown: Shown, event: StoredEvent): void {
  if (event.type === 'visual') {
    const window = shown.visuals.get(event.visualId)?.window ?? event.window ?? event.visualId;
    shown.visuals.set(event.visualId, { title: event.title, window });
    const placed = placedIn(shown, window, event.seq);
    const piece = { kind: 'visual' as const, visualId: event.visualId, title: event.title };
    const at = placed.findIndex(({ piece: it }) => it.kind === 'visual' && it.visualId === event.visualId);
    if (at >= 0) placed[at] = { seq: (placed[at] as Placed).seq, piece, html: event.html };
    else placed.push({ seq: event.seq, piece, html: event.html });
  } else if (event.type === 'ui' && event.window)
    placedIn(shown, event.window, event.seq).push({ seq: event.seq, piece: { kind: 'ui', blocks: event.blocks } });
  else if (event.type === 'visual-closed') {
    const window = shown.visuals.get(event.visualId)?.window;
    shown.visuals.delete(event.visualId);
    const placed = window === undefined ? undefined : shown.windows.get(window);
    if (placed) {
      const at = placed.findIndex(({ piece }) => piece.kind === 'visual' && piece.visualId === event.visualId);
      if (at >= 0) placed.splice(at, 1);
    }
  } else if (event.type === 'window-closed') {
    const listed = shown.listed.get(event.window);
    if (listed) listed.kept = shown.windows.get(event.window) ?? [];
    shown.windows.delete(event.window);
    for (const [visualId, visual] of shown.visuals) if (visual.window === event.window) shown.visuals.delete(visualId);
  } else if (event.type === 'window-deleted') shown.listed.delete(event.window);
  else if (event.type === 'moved') {
    const from = shown.windows.get(event.from);
    if (!from || event.from === event.to) return;
    const moving = event.piece === undefined ? from.splice(0) : from.splice(event.piece, 1);
    if (moving.length === 0) return;
    if (from.length === 0) {
      shown.windows.delete(event.from);
      shown.listed.delete(event.from);
    }
    const to = placedIn(shown, event.to, event.seq);
    to.push(...moving);
    to.sort((a, b) => a.seq - b.seq);
    for (const { piece } of moving) {
      const visual = piece.kind === 'visual' ? shown.visuals.get(piece.visualId) : undefined;
      if (visual) visual.window = event.to;
    }
  }
}

function placedIn(shown: Shown, window: string, seq: number): Placed[] {
  const placed = shown.windows.get(window) ?? [];
  shown.windows.delete(window);
  shown.windows.set(window, placed);
  shown.listed.set(window, { seq, kept: [] });
  return placed;
}

function windowTitle(pieces: WindowPiece[]): string | null {
  const last = pieces.findLast((piece) => piece.kind === 'visual');
  return last?.kind === 'visual' ? last.title : null;
}

function sameAsk(request: AskRequest): string {
  const options = request.options.map((option) => [option.id, option.label]);
  return JSON.stringify([request.kind, request.question, options, request.detail ?? null, request.fields ?? null]);
}
