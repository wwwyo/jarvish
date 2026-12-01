// The line between the wrapper and whatever thinks (Claude Code, later Pi). A harness turns the person's
// words into events; the wrapper keeps the conversation, the questions and the UI tools.
import type { AskRequest, JarvisEvent } from './events.ts';

/** What a harness may send. Turn starts, questions and stored offsets belong to the wrapper. */
export type HarnessEvent = Exclude<
  JarvisEvent,
  { type: 'turn-start' } | { type: 'ask' } | { type: 'ask-retry' } | { type: 'ask-closed' }
>;

export interface HarnessContext {
  conversationId: string;
  /** The harness's id from an earlier run, to resume. Null for a new conversation. */
  resumeId: string | null;
  /** The wrapper's MCP server for this conversation (show_ui). */
  mcp: { url: string; token: string };
  emit(event: HarnessEvent): void;
  /**
   * Asks the person to pick one option, shown on screen and read out by the voice. Resolves with the picked
   * option's id, or null on timeout and when the turn is stopped, so a harness treats null as no answer.
   */
  ask(request: AskRequest): Promise<string | null>;
}

export interface HarnessSession {
  /** The harness's own id for the conversation, stored so a restart can resume it. */
  readonly resumeId: string;
  /** Starts a turn. Resolves once the harness has taken the words; the turn ends with a `turn-end` event. */
  send(turnId: string, text: string): Promise<void>;
  /** Stops the turn in progress, if any, and sends its `turn-end` (aborted). */
  abort(): Promise<void>;
  close(): Promise<void>;
}

export interface Harness {
  readonly name: string;
  start(context: HarnessContext): Promise<HarnessSession>;
}
