import type { Effort } from '../src/effort.ts';
import type { PromptImage } from '../src/images.ts';
import type { Language } from '../src/language.ts';
import type { PermissionMode } from '../src/permission-mode.ts';
import type { WorkEvent } from '../src/work.ts';
import type { Assistant } from './assistant.ts';
import type { CommandSandbox } from './claude-code/sandbox.ts';
import type { ActionRequest, ContextDetail, JarvisEvent, ModelChoice } from './events.ts';
import type { HarnessTiming } from './timings.ts';
import type { Words } from './words/index.ts';

export type { ModelChoice } from './events.ts';

export type HarnessEvent = Exclude<
  JarvisEvent,
  | { type: 'turn-start' }
  | { type: 'turn-add' }
  | { type: 'action' }
  | { type: 'action-retry' }
  | { type: 'action-closed' }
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
  actionTimeoutMs?: number;
  permissionMode?: PermissionMode;
  commands: false | CommandSandbox;
  language(): Language;
  assistant?(): Assistant;
  mcp: { url: string; token: string };
  emit(event: HarnessEvent): void;
  action(request: ActionRequest): Promise<string | null>;
  actionForm?(request: ActionRequest): Promise<ActionAnswer>;
  measuring?(): boolean;
  timing?(turnId: string, timing: HarnessTiming): void;
}

export interface ActionAnswer {
  choice: string | null;
  values?: Record<string, string>;
}

export interface HarnessSession {
  readonly resumeId: string;
  send(turnId: string, text: string, images?: readonly PromptImage[]): Promise<void>;
  add?(turnId: string, text: string, images?: readonly PromptImage[]): Promise<boolean>;
  setModel?(model: string | null): void;
  readonly modelPending?: boolean;
  setEffort?(effort: Effort | null): void;
  readonly effortPending?: boolean;
  contextDetail?(): Promise<ContextDetail | null>;
  warm?(): void;
  compact(): Promise<boolean>;
  readonly running?: boolean;
  abort(): Promise<void>;
  close(): Promise<void>;
}

export interface JudgeRequest {
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
}

export interface TidyRequest {
  system: string;
  prompt: string;
  signal: AbortSignal;
}

export interface Harness {
  readonly name: string;
  judge?(request: JudgeRequest): Promise<unknown>;
  tidy?(request: TidyRequest): Promise<string | null>;
  warmTidy?(system: string): void;
  readonly models?: readonly ModelChoice[];
  defaultModelLabel?(w: Words): string;
  efforts?(model: string | null): readonly Effort[];
  start(context: HarnessContext): Promise<HarnessSession>;
  forget?(conversationId: string): Promise<void>;
}
