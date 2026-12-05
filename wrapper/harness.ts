// The line between the wrapper and whatever thinks (Claude Code, later Pi). A harness turns the person's
// words into events; the wrapper keeps the conversation, the questions and the UI tools.

import type { Language } from '../src/language.ts';
import type { Assistant } from './assistant.ts';
import type { AskRequest, ContextDetail, JarvisEvent, ModelChoice } from './events.ts';
import type { Words } from './words/index.ts';

export type { ModelChoice } from './events.ts';

/** What a harness may send. Turn starts, questions, reactions and stored offsets belong to the wrapper. */
export type HarnessEvent = Exclude<
  JarvisEvent,
  | { type: 'turn-start' }
  | { type: 'turn-add' }
  | { type: 'ask' }
  | { type: 'ask-retry' }
  | { type: 'ask-closed' }
  | { type: 'cleared' }
  | { type: 'reaction' }
>;

export interface HarnessContext {
  conversationId: string;
  /** The harness's id from an earlier run, to resume. Null for a new conversation. */
  resumeId: string | null;
  /** The model the owner picked for this conversation (one of the harness's `models`), or null for the default. */
  model: string | null;
  /**
   * The language the owner picked in the settings window, read again for each message, so a new pick holds from
   * the next message on. Jarvis answers in it whatever language the owner writes or speaks in.
   */
  language(): Language;
  /** The name the owner gave the assistant and how they call it, read again for each message like the language. */
  assistant?(): Assistant;
  /** The wrapper's MCP server for this conversation (show_ui). */
  mcp: { url: string; token: string };
  emit(event: HarnessEvent): void;
  /**
   * Asks the person to pick one option, shown on screen and read out by the voice. Resolves with the picked
   * option's id, or null on timeout and when the turn is stopped, so a harness treats null as no answer.
   */
  ask(request: AskRequest): Promise<string | null>;
  /**
   * Like `ask`, and when the person says something that picks none of the options, the question closes with no
   * choice and their words come back as `said`. They belong to this turn: the harness gives them to the model with
   * the no, so the conversation goes on with them and the turn is not stopped.
   */
  askAnswer?(request: AskRequest): Promise<AskAnswer>;
  /** Like `ask`, on a form card: with what the person filled in (`values`), for the one who asked alone. */
  askForm?(request: AskRequest): Promise<AskAnswer>;
}

/** What became of a question: the option picked, or null, with what the person said instead when they spoke. */
export interface AskAnswer {
  choice: string | null;
  said?: string;
  /** On a form card, what the person filled in, by field id (`FormValues`). Never put in an event or a log. */
  values?: Record<string, string>;
}

export interface HarnessSession {
  /** The harness's own id for the conversation, stored so a restart can resume it. */
  readonly resumeId: string;
  /** Starts a turn. Resolves once the harness has taken the words; the turn ends with a `turn-end` event. */
  send(turnId: string, text: string): Promise<void>;
  /**
   * Gives the person's words to the turn in progress, said while it works: the model takes them in at its next
   * pause between steps and goes on in the same turn, which still ends with one `turn-end`. False when no turn of
   * the harness's is running to take them (it just ended), so the wrapper starts a turn with them instead.
   */
  add?(turnId: string, text: string): Promise<boolean>;
  /**
   * Thinks with another model from the next message on (null: the default), keeping the talk so far. Only
   * called with one of the harness's `models`.
   */
  setModel?(model: string | null): void;
  /**
   * True while the model the next message will use has not answered yet: the harness still runs on the model
   * picked before it, and only a restart (the next message) applies the pick. A panel that reloads keeps
   * showing which model the pick will bring in, so this is read rather than remembered in the page.
   */
  readonly modelPending?: boolean;
  /** What fills the context now, row by row, or null when the harness cannot say (nothing started yet). */
  contextDetail?(): Promise<ContextDetail | null>;
  /**
   * Gets ready for the next message without sending one (the owner started talking, the panel connected, the
   * conversation was cleared), so the words are taken at once when they come. Doing nothing is fine.
   */
  warm?(): void;
  /** True while the harness is ready to take a message at once; false when the next message starts it first. */
  readonly running?: boolean;
  /** Stops the turn in progress, if any, and sends its `turn-end` (aborted). */
  abort(): Promise<void>;
  close(): Promise<void>;
}

export interface Harness {
  readonly name: string;
  /** The models the owner can pick from on the panel, besides the default. Empty when switching is not offered. */
  readonly models?: readonly ModelChoice[];
  /** What the default is, in a few words ("Claude Code's default"), for the panel, in the owner's language. */
  defaultModelLabel?(w: Words): string;
  start(context: HarnessContext): Promise<HarnessSession>;
}
