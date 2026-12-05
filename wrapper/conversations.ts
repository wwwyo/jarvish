// Keeps each conversation's harness session, its turn and its open questions, and hands every event to the
// store and to the clients listening. One turn runs at a time: a message that comes while it works is given to it
// (turn-add), never stops it.
import { randomBytes, randomUUID } from 'node:crypto';

import type { UiBlock } from '../src/ui/blocks.ts';
import { type FormValues, formValues, pickedByWords, pickOption, spokenQuestion } from './answers.ts';
import { AssistantNames } from './assistant.ts';
import type { AskClosedBy, AskRequest, ContextDetail, JarvisEvent, LiveEvent, StoredEvent } from './events.ts';
import type { Harness, HarnessEvent, HarnessSession, ModelChoice } from './harness.ts';
import type { AnswerReader } from './jev.ts';
import { PlainReplies } from './plain-text.ts';
import { shortWords } from './short-words.ts';
import type { Store } from './store.ts';
import type { Traces } from './telemetry.ts';
import { type PanelTiming, TurnTimings } from './timings.ts';
import { type Words, wordsFor } from './words/index.ts';

const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const REPLY_TO_ANSWER_MS = 120_000;

export function isConversationId(id: string): boolean {
  return CONVERSATION_ID.test(id);
}

export interface ConversationsOptions {
  store: Store;
  harness: Harness;
  /** The MCP URL handed to harnesses, for example http://127.0.0.1:8790/mcp. */
  mcpUrl: string;
  /** How long a question waits before it counts as no. */
  askTimeoutMs?: number;
  /** Reads words the plain word lists cannot (Jev). Null from it means the words picked no option. */
  readAnswer?: AnswerReader;
  /** Where each turn's trace goes (timings.ts); none while no collector is set. */
  traces?: Traces | null;
  /** Keeps what the owner says and what Jarvis answers in the memory's raw log (memory-log.ts). */
  memoryLog?: { observe(conversationId: string, event: JarvisEvent): void };
  /** After this many minutes without a word the next message starts a fresh conversation; 0 never does. */
  idleMinutes?: () => number;
  now?: () => number;
}

interface OpenAsk {
  turnId: string | null;
  request: AskRequest;
  /** What picks its answer, kept so the same question asked again while it is open waits on this one. */
  same: string;
  answer: Promise<Answered>;
  /** False when the question was already closed (by a click, the timeout or a stop). */
  settle(choice: string | null, by: AskClosedBy, heard?: string, values?: FormValues): boolean;
}

/** What became of a question: the option picked, or null, and on a form card what was filled in (never stored). */
interface Answered {
  choice: string | null;
  values?: FormValues;
}

/** What became of a message: a new turn, words given to the turn at work, or an answer to the open question. */
export type SendResult =
  /**
   * A new turn; its events follow the turn-start event at `seq`. With `added`, the words went to the turn in
   * progress instead (a turn-add event at `seq`), and what answers them follows it in that turn.
   */
  | { turnId: string; seq: number; added?: true }
  | { answered: string; choice: string }
  /** The question closed some other way (a click, the timeout) while the words were being read. */
  | { closed: string }
  | { duplicate: true }
  | { ignored: true };

interface Live {
  session: HarnessSession;
  /** The tools' version (refreshTools) when the session started: an older one starts again before a new turn. */
  tools: number;
  mcpToken: string;
  turnId: string | null;
  asks: Map<string, OpenAsk>;
  /** The turn whose end clears the conversation (clearAfterTurn), or null. */
  clearAfter: string | null;
  /**
   * That turn has ended and its clear waits in the queue: a message queued before it clears first too, so its words
   * never reach this session.
   */
  clearOwed: boolean;
  /** The turn that has said words so far, or null: a window opens only after a sentence about it (saidInTurn). */
  said: string | null;
  /** The turn answered with a reaction (react): its words are let go, so nothing is shown or read aloud. */
  reacted: string | null;
}

type Listener = (event: StoredEvent | LiveEvent) => void;

/** The models the panel offers for a conversation, the one picked (null: the harness's default), and whether
 * the pick has yet to answer. */
export interface ModelChoices {
  choices: readonly ModelChoice[];
  defaultLabel: string;
  selected: string | null;
  pending: boolean;
}

export class Conversations {
  readonly #store: Store;
  /** The assistant's name and the ways it is called (assistant.ts). */
  readonly #names: AssistantNames;
  readonly #harness: Harness;
  readonly #mcpUrl: string;
  readonly #askTimeoutMs: number;
  readonly #readAnswer: AnswerReader | undefined;
  readonly #live = new Map<string, Promise<Live>>();
  /** The same sessions, once made, to be read without waiting on a start that may still be running. */
  readonly #lives = new Map<string, Live>();
  readonly #byMcpToken = new Map<string, string>();
  readonly #listeners = new Map<string, Set<Listener>>();
  /** Messages to one conversation are taken one after another. */
  readonly #queues = new Map<string, Promise<unknown>>();
  /** The conversations whose questions and turns left open by an earlier run were closed (#closeLeftOpen). */
  readonly #tidied = new Set<string>();
  /**
   * Per conversation, the windows open now and the visuals open in them, with their titles: read from the store
   * once, then kept up to date.
   */
  readonly #shown = new Map<string, Shown>();
  /** Per conversation, the window the turn in progress last showed something in, so the rest of the reply joins it. */
  readonly #turnWindows = new Map<string, { turnId: string; window: string }>();
  /** Per conversation, the last status a harness sent, so an unchanged one is not stored again. */
  readonly #statuses = new Map<string, string>();
  /**
   * Per conversation, the notices shown since the last turn started, by what they say. The same notice again in
   * that time (two steps that both found the same permission missing) is not shown or spoken twice.
   */
  readonly #notices = new Map<string, Map<string, StoredEvent>>();
  /** Goes up when the wrapper's own tools change (debug mode switched), so sessions take the new list. */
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

  /**
   * Takes the person's words. While a question is open they answer it when they clearly pick one of its options
   * (`answered`). Words that pick no option are not an answer and leave the question open: the voice hears
   * everything said near the Mac, so talk never takes a card down; only a pick (click or words), the timeout or a
   * stop closes it, and the words go on like any others. While a turn works, they go to it (`added`): Jarvis takes
   * them in at its next pause between steps (with a question open, once the step it holds is settled) and goes on,
   * so talking to it never stops its work; to stop, the person says so and Jarvis ends the turn. Only a turn whose
   * end clears the conversation is stopped, so the words start the fresh one. Otherwise they start a turn. A
   * repeated idempotency key is ignored (`duplicate`), unless the harness never took the words the first time.
   * Resolves once the harness has taken the words; the answer arrives as events.
   */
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
        const open = this.#newestAsk(live);
        if (open) {
          const answer = await this.#answerWithWords(conversationId, live, open[0], open[1], text);
          if (answer) {
            taken = true;
            return answer;
          }
        }
        if (live.turnId && live.clearAfter !== live.turnId && live.session.add) {
          const turnId = live.turnId;
          // False when the turn ended as the words came: they start the next one.
          if (await live.session.add(turnId, text).catch(() => false)) {
            taken = true;
            const { seq } = this.#append(conversationId, { type: 'turn-add', turnId, text });
            return { turnId, seq, added: true };
          }
        }
        if (live.turnId) await this.#stop(conversationId, live);
        // A clear the stopped turn asked for comes first, so these words start the fresh conversation.
        if (live.clearAfter !== null || live.clearOwed) {
          await this.#clearNow(conversationId);
          live = await this.#ensureLive(conversationId);
        }
        if (live.tools !== this.#tools) live = await this.#restart(conversationId, live);
        const turnId = randomUUID();
        live.turnId = turnId;
        const { seq } = this.#append(conversationId, { type: 'turn-start', turnId, text });
        this.#timings.start(turnId, conversationId, received, live.session.running === false);
        try {
          await live.session.send(turnId, text);
          taken = true;
          this.#timings.handed(turnId, live.session.resumeId);
          // The harness may have had to start a new session of its own (a resume that failed).
          this.#store.setHarnessSession(conversationId, this.#harness.name, live.session.resumeId);
        } catch (error) {
          this.#failTurn(conversationId, live, turnId, error);
        }
        return { turnId, seq };
      } finally {
        // Words the harness never took may be sent again with the same key.
        if (!taken) this.#store.releaseMessage(conversationId, key);
      }
    });
  }

  /**
   * Stops the turn in progress (barge-in). Open questions close as no. Not queued behind the message that started
   * the turn: that message may still be waiting on the harness (Claude Code starting, or not taking the words),
   * and the stop is what lets it go.
   */
  async abort(conversationId: string): Promise<void> {
    const live = await this.#live.get(conversationId)?.catch(() => null);
    if (live?.turnId) await this.#stop(conversationId, live);
    if (live && live.clearAfter !== null) await this.#owe(conversationId, live);
  }

  /**
   * Gets the conversation's session ready for a message that has not come yet (the owner started talking, the
   * panel connected), so the harness's start does not hold up the answer. Never waits and never fails: a session
   * that cannot start says so when a message comes.
   */
  warm(conversationId: string): void {
    void this.#enqueue(conversationId, async () => {
      await this.#clearIfIdle(conversationId);
      let live = await this.#ensureLive(conversationId, true);
      if (live.turnId || live.clearAfter !== null || live.clearOwed) return;
      if (live.tools !== this.#tools) live = await this.#restart(conversationId, live, true);
      live.session.warm?.();
    }).catch(() => undefined);
  }

  /** What the panel measured for a turn started by voice, sent with the turn's trace (timings.ts). */
  panelTiming(timing: PanelTiming): void {
    this.#timings.panel(timing);
  }

  /**
   * Starts the conversation over, as clearing it does: the turn in progress stops, its session closes, and the next
   * message starts a fresh one with nothing of the talk before it. The windows open stay; the panel shows the
   * conversation from the `cleared` event on.
   */
  clear(conversationId: string): Promise<void> {
    return this.#enqueue(conversationId, () => this.#clearNow(conversationId));
  }

  /**
   * Clears the conversation once the turn in progress ends (conversation_clear: the user asked Jarvis to start over),
   * so the reply that says so is not cut off with its session. With no turn running, it clears now. A message that
   * stops the turn first clears it, then starts the fresh conversation.
   */
  async clearAfterTurn(conversationId: string): Promise<void> {
    const live = await this.#live.get(conversationId)?.catch(() => null);
    if (live?.turnId) live.clearAfter = live.turnId;
    else await this.clear(conversationId);
  }

  /**
   * Queues the clear a turn asked for, once that turn is over. It clears only the session it was asked in: a message
   * queued before it may already have cleared that one and started a fresh conversation.
   */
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
    if ((this.#lives.get(conversationId)?.asks.size ?? 0) > 0) return false;
    if (kind === 'noise') return true;
    const last = this.#store.lastEvent(conversationId, ['turn-start', 'turn-add', 'turn-end', 'cleared']);
    return last?.type !== 'turn-end' || this.#now() - Date.parse(last.at) > REPLY_TO_ANSWER_MS;
  }

  async #clearIfIdle(conversationId: string): Promise<void> {
    const minutes = this.#idleMinutes();
    if (minutes <= 0) return;
    const live = this.#lives.get(conversationId);
    if (live && (live.turnId || live.asks.size > 0 || live.clearAfter !== null || live.clearOwed)) return;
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
      for (const ask of live.asks.values()) ask.settle(null, 'abort');
      if (this.#lives.get(conversationId) === live) this.#lives.delete(conversationId);
      this.#live.delete(conversationId);
      this.#byMcpToken.delete(live.mcpToken);
      await live.session.close().catch(() => undefined);
    }
    this.#store.forgetHarnessSessions(conversationId);
    this.#statuses.delete(conversationId);
    this.#notices.delete(conversationId);
    this.#append(conversationId, { type: 'cleared' });
  }

  /** What fills the conversation's context now, row by row; null before its session starts or when it cannot say. */
  async contextDetail(conversationId: string): Promise<ContextDetail | null> {
    const live = await this.#live.get(conversationId)?.catch(() => null);
    return (await live?.session.contextDetail?.().catch(() => null)) ?? null;
  }

  /**
   * The person picked an option (a click), with what they filled in on a form card. False when the question is not
   * open, has no such option, or the values do not fit its fields (a required one left empty). The values go only to
   * the one who asked: never into an event, the conversation or a log.
   */
  answer(conversationId: string, askId: string, choice: string, values?: Record<string, unknown>): Promise<boolean> {
    const live = this.#live.get(conversationId);
    if (!live) return Promise.resolve(false);
    return live.then((it) => {
      const ask = it.asks.get(askId);
      if (!ask?.request.options.some((option) => option.id === choice)) return false;
      const sent = formValues(ask.request, choice, values);
      if (sent === null) return false;
      return ask.settle(choice, 'person', undefined, ask.request.fields?.length ? sent : undefined);
    });
  }

  /** Replays stored events after `afterSeq`, then follows new ones until the returned function is called. */
  follow(conversationId: string, afterSeq: number, listener: Listener): () => void {
    let set = this.#listeners.get(conversationId);
    if (!set) {
      set = new Set();
      this.#listeners.set(conversationId, set);
    }
    // Adding the listener before reading the store means nothing appended in between is lost;
    // the seq check drops what the replay already delivered.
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

  /** Hands a live event to the clients listening now, without storing it. Returns how many listen. */
  broadcast(conversationId: string, event: LiveEvent): number {
    const listeners = [...(this.#listeners.get(conversationId) ?? [])];
    for (const listener of listeners) listener(event);
    return listeners.length;
  }

  /** The models the owner can pick for the conversation. */
  models(conversationId: string): ModelChoices {
    return {
      choices: this.#harness.models ?? [],
      defaultLabel: this.#harness.defaultModelLabel?.(this.words()) ?? this.words().model.default,
      selected: this.#pickedModel(conversationId),
      // A session not started yet has nothing picked but not applied: the first message starts it with the pick.
      pending: this.#lives.get(conversationId)?.session?.modelPending === true,
    };
  }

  /**
   * Picks the model the conversation thinks with from the next message on (null: the default). False when the
   * harness does not offer that model.
   */
  setModel(conversationId: string, model: string | null): Promise<boolean> {
    if (model !== null && !(this.#harness.models ?? []).some((choice) => choice.id === model)) {
      return Promise.resolve(false);
    }
    return this.#enqueue(conversationId, async () => {
      this.#store.ensureConversation(conversationId, this.#harness.name);
      this.#store.setModel(conversationId, this.#harness.name, model);
      const live = await this.#live.get(conversationId)?.catch(() => null);
      live?.session.setModel?.(model);
      return true;
    });
  }

  /** The kept pick, if the harness still offers it. */
  /** The owner's words in the language they picked in the settings window, as it is now. */
  words(): Words {
    return wordsFor(this.#store.language());
  }

  #pickedModel(conversationId: string): string | null {
    const model = this.#store.modelFor(conversationId, this.#harness.name);
    return model !== null && (this.#harness.models ?? []).some((choice) => choice.id === model) ? model : null;
  }

  /** The title of a visual shown in the conversation and not closed since, or null. */
  visualTitle(conversationId: string, visualId: string): string | null {
    return this.#shownIn(conversationId).visuals.get(visualId)?.title ?? null;
  }

  /** The window an open visual shows in, or null. */
  visualWindow(conversationId: string, visualId: string): string | null {
    return this.#shownIn(conversationId).visuals.get(visualId)?.window ?? null;
  }

  /**
   * The windows something shows in, each with its title (its newest visual's, as its title bar says) and what is
   * in it, all read from the conversation's record. The one Jarvis last added to or redrew comes last: it is the
   * one that came to the front, what "this" points at.
   */
  windows(conversationId: string): WindowView[] {
    return [...this.#shownIn(conversationId).windows].map(([window, placed]) => {
      const pieces = placed.map(({ piece }) => piece);
      return { window, title: windowTitle(pieces), pieces };
    });
  }

  /**
   * Moves the piece at `piece` in the window `from` (or all of its pieces) to the window `to`, which comes to the
   * front. Returns whether `from` is left with nothing (it is gone then).
   */
  move(conversationId: string, from: string, to: string, piece?: number): boolean {
    this.#append(conversationId, { type: 'moved', from, to, ...(piece === undefined ? {} : { piece }) });
    const last = this.#turnWindows.get(conversationId);
    const emptied = !this.windowOpen(conversationId, from);
    if (emptied && last?.window === from) this.#turnWindows.set(conversationId, { ...last, window: to });
    return emptied;
  }

  /** Whether something shows in the window (it was shown there and the window is not closed since). */
  windowOpen(conversationId: string, window: string): boolean {
    return this.#shownIn(conversationId).windows.has(window);
  }

  /** The window the turn already showed something in, or null (no turn, or nothing shown yet). */
  turnWindow(conversationId: string, turnId: string | null): string | null {
    const last = this.#turnWindows.get(conversationId);
    return turnId !== null && last?.turnId === turnId ? last.window : null;
  }

  /**
   * Closes a window: what showed in it is gone and its visuals are closed. Returns the visuals that were open in
   * it, so their kept changes can be let go of.
   */
  closeWindow(conversationId: string, window: string): string[] {
    const closed = [...this.#shownIn(conversationId).visuals]
      .filter(([, visual]) => visual.window === window)
      .map(([visualId]) => visualId);
    this.#append(conversationId, { type: 'window-closed', window });
    const last = this.#turnWindows.get(conversationId);
    if (last?.window === window) this.#turnWindows.delete(conversationId);
    return closed;
  }

  #shownIn(conversationId: string): Shown {
    let shown = this.#shown.get(conversationId);
    if (!shown) {
      shown = { visuals: new Map(), windows: new Map() };
      for (const event of this.#store.events(conversationId, 0)) track(shown, event);
      this.#shown.set(conversationId, shown);
    }
    return shown;
  }

  /** The conversation an MCP token belongs to, or null for an unknown token. */
  conversationForMcpToken(token: string): string | null {
    return this.#byMcpToken.get(token) ?? null;
  }

  /** Events from the wrapper's own tools (show_ui), tied to the turn in progress. */
  async emitFromTool(conversationId: string, make: (turnId: string | null) => JarvisEvent): Promise<void> {
    const live = await this.#live.get(conversationId);
    this.#append(conversationId, make(live?.turnId ?? null));
  }

  /**
   * A question from the wrapper's own tools (a desktop step to allow), on the same card and voice as the
   * harness's. Null when the conversation is not running, the question times out or the turn stops.
   */
  async askFromTool(conversationId: string, request: AskRequest): Promise<string | null> {
    return (await this.askFormFromTool(conversationId, request)).choice;
  }

  /**
   * The same, on a form card (`request.fields`): with what the person filled in, for the tool that asked alone (a
   * key typed for a server goes to the Keychain, never back to the model).
   */
  async askFormFromTool(
    conversationId: string,
    request: AskRequest,
  ): Promise<{ choice: string | null; values: FormValues }> {
    const live = await this.#live.get(conversationId)?.catch(() => null);
    if (!live) return { choice: null, values: {} };
    const { choice, values } = await this.#ask(conversationId, live, request);
    return { choice, values: values ?? {} };
  }

  /**
   * Puts a reaction on the words of the turn in progress (conversation_react), in place of an answer in words.
   * False when no turn runs, so there are no words to react to.
   */
  async react(conversationId: string, emoji: string): Promise<boolean> {
    const live = await this.#live.get(conversationId);
    const turnId = live?.turnId ?? null;
    if (turnId === null) return false;
    this.#append(conversationId, { type: 'reaction', turnId, emoji });
    if (live) live.reacted = turnId;
    return true;
  }

  /**
   * Whether the turn in progress has said some words yet (true when no turn runs). show_ui and show_visual open a
   * window only after Jarvis's sentence about it, which is read aloud while the window fills.
   */
  async saidInTurn(conversationId: string): Promise<boolean> {
    const live = await this.#live.get(conversationId)?.catch(() => null);
    if (!live?.turnId) return true;
    return live.said === live.turnId;
  }

  /**
   * Asks the screens listening now to mute the microphone once the turn in progress has ended and been read aloud
   * (microphone_mute). Returns how many listen: with none, nothing mutes.
   */
  async muteAfterTurn(conversationId: string): Promise<number> {
    const live = await this.#live.get(conversationId)?.catch(() => null);
    return this.broadcast(conversationId, { type: 'mute', turnId: live?.turnId ?? null });
  }

  /**
   * The wrapper's own tools changed (debug mode switched on or off). A harness reads the tools of the jarvis server
   * when its session starts, so each conversation starts its session again, resuming the same talk, before its
   * next turn.
   */
  refreshTools(): void {
    this.#tools += 1;
  }

  async close(): Promise<void> {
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

  /** The conversation's session, started if need be; `quiet` leaves out the notice when it cannot start. */
  #ensureLive(conversationId: string, quiet = false): Promise<Live> {
    const existing = this.#live.get(conversationId);
    if (existing) return existing;
    this.#closeLeftOpen(conversationId);
    const starting = this.#start(conversationId, quiet);
    this.#live.set(conversationId, starting);
    // A failed start is not kept, so the next message tries again.
    starting.catch(() => this.#live.delete(conversationId));
    return starting;
  }

  /** Closes a session and starts it again on the same talk (its harness session is resumed). */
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
        language: () => this.#store.language(),
        assistant: () => this.#names.assistant(),
        mcp: { url: this.#mcpUrl, token: mcpToken },
        // Replies reach everything (the notch, the voice, the store, the memory's log) as plain text.
        emit: (event) => {
          for (const plain of replies.pass(event)) this.#fromHarness(conversationId, live, plain);
        },
        ask: async (request) => (await this.#ask(conversationId, live, request)).choice,
        askForm: (request) => this.#ask(conversationId, live, request),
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
    // Words after a reaction are let go: the reaction is the whole answer (conversation_react).
    if ((event.type === 'text-delta' || event.type === 'text-end') && event.turnId === live.reacted) return;
    if (event.type === 'text-delta' && /\S/.test(event.text)) live.said = event.turnId;
    if (event.type === 'text-delta') this.#timings.words(event.turnId);
    else if (event.type === 'tool' && event.phase === 'start') this.#timings.step(event.turnId);
    if (event.type === 'turn-end') {
      if (event.turnId !== live.turnId) return; // a late end of a turn already stopped
      live.turnId = null;
      this.#closeAsks(live, 'abort');
      // The harness may have started a new session of its own during the turn (a resume that failed).
      this.#store.setHarnessSession(conversationId, this.#harness.name, live.session.resumeId);
    }
    if (event.type === 'turn-end' && live.clearAfter === event.turnId) {
      this.#append(conversationId, event);
      void this.#owe(conversationId, live).catch((error) => console.error('[jarvis] could not clear:', error));
      return;
    }
    if (event.type === 'status') {
      // A harness may say the same thing after every answer; only a change is news.
      const key = JSON.stringify([event.model, event.context]);
      if (this.#statuses.get(conversationId) === key) return;
      this.#statuses.set(conversationId, key);
    }
    this.#append(conversationId, event);
  }

  #ask(conversationId: string, live: Live, request: AskRequest): Promise<Answered> {
    const turnId = live.turnId;
    // The same question while it is still open (two steps that each need the same yes) is one card: both wait
    // on its answer.
    const same = sameAsk(request);
    for (const open of live.asks.values()) {
      if (open.turnId === turnId && open.same === same) return open.answer;
    }
    const askId = randomUUID();
    let answered: (answer: Answered) => void = () => undefined;
    const answer = new Promise<Answered>((resolve) => {
      answered = resolve;
    });
    const timer = setTimeout(() => settle(null, 'timeout'), this.#askTimeoutMs);
    // Whichever comes first (a click, words, the timeout, a stop) closes it; the rest find it gone.
    const settle = (choice: string | null, by: AskClosedBy, heard?: string, values?: FormValues): boolean => {
      if (!live.asks.delete(askId)) return false;
      clearTimeout(timer);
      this.#append(conversationId, {
        type: 'ask-closed',
        askId,
        choice,
        by,
        ...(heard === undefined ? {} : { heard }),
      });
      // What was filled in goes to the one who asked, never into the event above.
      answered(values ? { choice, values } : { choice });
      return true;
    };
    live.asks.set(askId, { turnId, request, same, answer, settle });
    this.#append(conversationId, {
      type: 'ask',
      turnId,
      askId,
      spoken: spokenQuestion(request, this.words()),
      ...request,
    });
    return answer;
  }

  /** The question asked last, which is the one the voice read out. */
  #newestAsk(live: Live): [string, OpenAsk] | null {
    return [...live.asks.entries()].at(-1) ?? null;
  }

  /**
   * The plain word lists first; only when they cannot tell, Jev. Null when the words pick no option: they are not an
   * answer, the question stays open, and send() gives them to the turn like any other words.
   */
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
    // A form is sent from the card only: what it asks is typed, never said. Words can only turn it down.
    if (choice !== null && !pickedByWords(ask.request, choice)) choice = null;
    if (choice === null) return null;
    return ask.settle(choice, 'person', words) ? { answered: askId, choice } : { closed: askId };
  }

  async #stop(conversationId: string, live: Live): Promise<void> {
    const turnId = live.turnId;
    // A clear the turn asked for is left to whoever stops it, not to the turn's end: a message that stops it must
    // clear before its own turn starts, not after.
    const clearAfter = live.clearAfter;
    live.clearAfter = null;
    this.#closeAsks(live, 'abort');
    try {
      await live.session.abort();
    } finally {
      live.clearAfter = clearAfter;
      // The harness should have ended the turn; make sure the clients hear it either way.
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

  /**
   * Closes what an earlier run of the wrapper left open in the store: a question it was waiting on and a turn it was
   * in when it stopped (the app quit, crashed or restarted itself). Nothing answers them any more, and left open the
   * panel would show Jarvis waiting on the owner for good, the question's window would hold a card no click can
   * answer, and the voice would never let the owner cut in. Done once per conversation, before this run has made a
   * question or a turn of its own there.
   */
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
    for (const askId of asks) this.#append(conversationId, { type: 'ask-closed', askId, choice: null, by: 'abort' });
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
    const shown = this.#shown.get(conversationId);
    if (shown) track(shown, stored);
    if ((event.type === 'ui' || event.type === 'visual') && event.turnId !== null && event.window) {
      this.#turnWindows.set(conversationId, { turnId: event.turnId, window: event.window });
    }
    for (const listener of this.#listeners.get(conversationId) ?? []) listener(stored);
    try {
      this.#memoryLog?.observe(conversationId, event);
    } catch (error) {
      console.error('[jarvis] memory log:', (error as Error).message);
    }
    return stored;
  }
}

/** One thing shown in a window, in the order shown: UI pieces (show_ui) or a visual (show_visual). */
export type WindowPiece = { kind: 'ui'; blocks: UiBlock[] } | { kind: 'visual'; visualId: string; title: string };

/** A window something shows in, as the tools that read the windows give it. */
export interface WindowView {
  window: string;
  /** Its newest visual's title, or null when only UI pieces show in it. */
  title: string | null;
  pieces: WindowPiece[];
}

interface Shown {
  visuals: Map<string, { title: string; window: string }>;
  /**
   * The windows something shows in, with what is in each in the order it was shown (`seq`, where it was first
   * shown), the one last added to, redrawn or moved to last.
   */
  windows: Map<string, Placed[]>;
}

interface Placed {
  seq: number;
  piece: WindowPiece;
}

function track(shown: Shown, event: StoredEvent): void {
  if (event.type === 'visual') {
    // Visuals stored before windows had names each showed in a window of their own.
    const window = shown.visuals.get(event.visualId)?.window ?? event.window ?? event.visualId;
    shown.visuals.set(event.visualId, { title: event.title, window });
    const placed = placedIn(shown, window);
    const piece = { kind: 'visual' as const, visualId: event.visualId, title: event.title };
    // A redrawn visual stays where it stands.
    const at = placed.findIndex(({ piece: it }) => it.kind === 'visual' && it.visualId === event.visualId);
    if (at >= 0) placed[at] = { seq: (placed[at] as Placed).seq, piece };
    else placed.push({ seq: event.seq, piece });
  } else if (event.type === 'ui' && event.window)
    placedIn(shown, event.window).push({ seq: event.seq, piece: { kind: 'ui', blocks: event.blocks } });
  else if (event.type === 'visual-closed') {
    const window = shown.visuals.get(event.visualId)?.window;
    shown.visuals.delete(event.visualId);
    const placed = window === undefined ? undefined : shown.windows.get(window);
    if (placed) {
      const at = placed.findIndex(({ piece }) => piece.kind === 'visual' && piece.visualId === event.visualId);
      if (at >= 0) placed.splice(at, 1);
    }
  } else if (event.type === 'window-closed') {
    shown.windows.delete(event.window);
    for (const [visualId, visual] of shown.visuals) if (visual.window === event.window) shown.visuals.delete(visualId);
  } else if (event.type === 'moved') {
    const from = shown.windows.get(event.from);
    if (!from || event.from === event.to) return;
    const moving = event.piece === undefined ? from.splice(0) : from.splice(event.piece, 1);
    if (moving.length === 0) return;
    if (from.length === 0) shown.windows.delete(event.from);
    const to = placedIn(shown, event.to);
    to.push(...moving);
    to.sort((a, b) => a.seq - b.seq);
    for (const { piece } of moving) {
      const visual = piece.kind === 'visual' ? shown.visuals.get(piece.visualId) : undefined;
      if (visual) visual.window = event.to;
    }
  }
}

/** What shows in a window something is added to or redrawn in, which moves it last (it comes to the front). */
function placedIn(shown: Shown, window: string): Placed[] {
  const placed = shown.windows.get(window) ?? [];
  shown.windows.delete(window);
  shown.windows.set(window, placed);
  return placed;
}

function windowTitle(pieces: WindowPiece[]): string | null {
  const last = pieces.findLast((piece) => piece.kind === 'visual');
  return last?.kind === 'visual' ? last.title : null;
}

/** Two questions are the same when the card would show the same thing and offer the same answers. */
function sameAsk(request: AskRequest): string {
  const options = request.options.map((option) => [option.id, option.label]);
  return JSON.stringify([request.kind, request.question, options, request.detail ?? null, request.fields ?? null]);
}
