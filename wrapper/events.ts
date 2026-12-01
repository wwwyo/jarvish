// What a client (the web UI, the voice) hears from a conversation. Every harness speaks through these,
// so a client never knows which one answered.
import type { UiBlock } from '../src/ui/blocks.ts';

export type TurnEndReason = 'completed' | 'failed' | 'aborted';

/** Why the wrapper needs the person. Each kind comes with one plain sentence and, where there is one, a next step. */
export type NoticeKind = 'sign-in' | 'signed-in' | 'limit' | 'not-installed' | 'stopped' | 'failed';

export type JarvisEvent =
  | { type: 'turn-start'; turnId: string; text: string }
  /** Part of the answer. A harness that only knows the whole answer at the end sends it as one delta. */
  | { type: 'text-delta'; turnId: string; text: string }
  | { type: 'ui'; turnId: string | null; blocks: UiBlock[] }
  /** Stop speaking and hold back answers until the person calls Jarvis by name. */
  | { type: 'quiet'; turnId: string | null }
  | { type: 'tool'; turnId: string; phase: 'start' | 'end'; name: string }
  /** A yes/no question before a risky step. The answer goes to POST /conversations/:id/answers/:askId. */
  | { type: 'ask'; turnId: string | null; askId: string; question: string }
  | { type: 'ask-closed'; askId: string; yes: boolean; by: 'person' | 'timeout' | 'abort' }
  | { type: 'notice'; kind: NoticeKind; message: string; url?: string }
  | { type: 'turn-end'; turnId: string; reason: TurnEndReason };

export type StoredEvent = JarvisEvent & { seq: number; at: string };
