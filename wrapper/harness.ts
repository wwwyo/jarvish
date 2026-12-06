import type { Effort } from '../src/effort.ts';
import type { Language } from '../src/language.ts';
import type { WorkEvent } from '../src/work.ts';
import type { Assistant } from './assistant.ts';
import type { AskRequest, ContextDetail, JarvisEvent, ModelChoice } from './events.ts';
import type { HarnessTiming } from './timings.ts';
import type { Words } from './words/index.ts';

export type { ModelChoice } from './events.ts';

export type HarnessEvent = Exclude<
  JarvisEvent,
  | { type: 'turn-start' }
  | { type: 'turn-add' }
  | { type: 'ask' }
  | { type: 'ask-retry' }
  | { type: 'ask-closed' }
  | { type: 'cleared' }
  | { type: 'reaction' }
  | WorkEvent
>;

export interface HarnessContext {
  conversationId: string;
  resumeId: string | null;
  model: string | null;
  effort?: Effort | null;
  instructions?: string;
  askTimeoutMs?: number;
  language(): Language;
  assistant?(): Assistant;
  mcp: { url: string; token: string };
  emit(event: HarnessEvent): void;
  ask(request: AskRequest): Promise<string | null>;
  askForm?(request: AskRequest): Promise<AskAnswer>;
  measuring?(): boolean;
  timing?(turnId: string, timing: HarnessTiming): void;
}

export interface AskAnswer {
  choice: string | null;
  values?: Record<string, string>;
}

export interface HarnessSession {
  readonly resumeId: string;
  send(turnId: string, text: string): Promise<void>;
  add?(turnId: string, text: string): Promise<boolean>;
  setModel?(model: string | null): void;
  readonly modelPending?: boolean;
  setEffort?(effort: Effort | null): void;
  readonly effortPending?: boolean;
  contextDetail?(): Promise<ContextDetail | null>;
  warm?(): void;
  readonly running?: boolean;
  abort(): Promise<void>;
  close(): Promise<void>;
}

export interface JudgeRequest {
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
}

export interface Harness {
  readonly name: string;
  judge?(request: JudgeRequest): Promise<unknown>;
  readonly models?: readonly ModelChoice[];
  defaultModelLabel?(w: Words): string;
  efforts?(model: string | null): readonly Effort[];
  start(context: HarnessContext): Promise<HarnessSession>;
}
