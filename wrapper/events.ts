// What a client (the web UI, the voice) hears from a conversation. Every harness speaks through these,
// so a client never knows which one answered.
import type { UiBlock } from '../src/ui/blocks.ts';

export type TurnEndReason = 'completed' | 'failed' | 'aborted';

/** Why the wrapper needs the person. Each kind comes with one plain sentence and, where there is one, a next step. */
export type NoticeKind =
  | 'sign-in'
  | 'signed-in'
  | 'limit'
  | 'not-installed'
  | 'stopped'
  | 'failed'
  | 'blocked'
  /** A macOS permission Jarvis needs and only the owner can give (Accessibility). */
  | 'permission'
  /** Something went wrong, but the talk goes on (an entry of what Jarvis always loads could not be read). */
  | 'warning';

/** Whether Claude Code is signed in, as the app's first-start screen sees it (GET /claude/sign-in). */
export type SignInState =
  | { state: 'signed-in' }
  | { state: 'signed-out' }
  /** `claude auth login` is running; the link appears once it has printed it. */
  | { state: 'waiting'; url: string | null }
  | { state: 'not-installed' }
  | { state: 'failed'; message: string };

/** One answer the person can pick, by click or by voice. */
export interface AskOption {
  id: string;
  label: string;
}

/** permission: may Jarvis take a step (allow / deny). question: Jarvis asks the person to pick one of its options. */
export type AskKind = 'permission' | 'question';

/** What a harness asks the person. */
export interface AskRequest {
  kind: AskKind;
  question: string;
  options: AskOption[];
  /** What will really run (a command, a page tool's input), shown on the card and never spoken. */
  detail?: string;
}

/** How a question was closed: the person picked (by click or by words), it waited too long, or the turn stopped. */
export type AskClosedBy = 'person' | 'timeout' | 'abort';

export type JarvisEvent =
  | { type: 'turn-start'; turnId: string; text: string }
  /** Part of the answer. A harness that only knows the whole answer at the end sends it as one delta. */
  | { type: 'text-delta'; turnId: string; text: string }
  | { type: 'ui'; turnId: string | null; blocks: UiBlock[] }
  /**
   * A free-form visual (HTML) the app draws in a sandboxed frame. A later one with the same `visualId` replaces
   * it where it stands (update_visual).
   */
  | { type: 'visual'; turnId: string | null; visualId: string; title: string; html: string }
  /** The visual is taken off the panel (close_visual). */
  | { type: 'visual-closed'; visualId: string }
  | { type: 'tool'; turnId: string; phase: 'start' | 'end'; name: string }
  /**
   * A question the turn waits on. Answered by POST /conversations/:id/answers/:askId with an option id (a click),
   * or by the person's words sent as a message while it is open (typed or spoken).
   */
  /** `spoken` is the question as the voice reads it, with how to answer. */
  | ({ type: 'ask'; turnId: string | null; askId: string; spoken: string } & AskRequest)
  /** The person's words did not clearly pick one option; the question stays open. */
  | { type: 'ask-retry'; askId: string; heard: string; message: string }
  /** `choice` is the picked option id, or null when nobody picked. `heard` is the words that picked it. */
  | { type: 'ask-closed'; askId: string; choice: string | null; by: AskClosedBy; heard?: string }
  | { type: 'notice'; kind: NoticeKind; message: string; url?: string }
  | { type: 'turn-end'; turnId: string; reason: TurnEndReason };

export type StoredEvent = JarvisEvent & { seq: number; at: string };

/** What a visual's agent bridge answers to (UI SDK's createAgent inside the frame). */
export type VisualMethod = 'snapshot' | 'query' | 'act';

/**
 * Events sent to the clients listening now and never stored or replayed: a call only means something while
 * the tool that made it waits.
 */
export type LiveEvent = {
  type: 'visual-call';
  callId: string;
  visualId: string;
  method: VisualMethod;
  input: unknown;
};
