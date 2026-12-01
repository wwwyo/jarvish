// The line between the wrapper and whatever thinks (Claude Code, later Pi). A harness turns the person's
// words into events; the wrapper keeps the conversation, the questions and the UI tools.
import type { JarvisEvent } from './events.ts';

/** What a harness may send. Turn starts, closed questions and stored offsets belong to the wrapper. */
export type HarnessEvent = Exclude<JarvisEvent, { type: 'turn-start' } | { type: 'ask' } | { type: 'ask-closed' }>;

export interface HarnessContext {
  conversationId: string;
  /** The harness's id from an earlier run, to resume. Null for a new conversation. */
  resumeId: string | null;
  /** The wrapper's MCP server for this conversation (show_ui, quiet). */
  mcp: { url: string; token: string };
  emit(event: HarnessEvent): void;
  /**
   * Asks the person a yes/no question in plain words. Resolves false on no, on timeout, and when the turn is
   * stopped, so a harness can always treat anything but true as a no.
   */
  ask(question: string): Promise<boolean>;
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
