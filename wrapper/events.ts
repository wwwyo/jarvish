import type { Language } from '../src/language.ts';
import type { WorkEvent } from '../src/work.ts';
import type { VoiceCall } from './voice-calls.ts';

export type TurnEndReason = 'completed' | 'failed' | 'aborted';

export type NoticeKind =
  | 'sign-in'
  | 'signed-in'
  | 'limit'
  | 'not-installed'
  | 'stopped'
  | 'failed'
  | 'blocked'
  | 'permission'
  | 'warning'
  | 'restarted';

export type SignInState =
  | { state: 'signed-in' }
  | { state: 'signed-out' }
  | { state: 'waiting'; url: string | null }
  | { state: 'not-installed' }
  | { state: 'failed'; message: string };

export interface ActionOption {
  id: string;
  label: string;
}

export type ActionKind = 'permission' | 'question';

export interface ActionField {
  id: string;
  label: string;
  type: 'text' | 'secret' | 'number' | 'choice';
  required?: boolean;
  choices?: ActionOption[];
  hint?: string;
}

export interface ActionRequest {
  kind: ActionKind;
  question: string;
  options: ActionOption[];
  fields?: ActionField[];
  detail?: string;
  say?: string;
}

export interface ModelInfo {
  id: string;
  name: string;
}

export interface ModelChoice {
  id: string;
  label: string;
}

export interface ContextDetail extends ContextUse {
  model: string | null;
  parts: { id: string; name: string; tokens: number; kind: 'used' | 'buffer' | 'free' }[];
  items: { group: 'mcp' | 'memory' | 'skill' | 'agent'; name: string; tokens: number }[];
}

export interface ContextUse {
  used: number;
  size: number;
  percent: number;
}

export type TurnFrom =
  | { work: string; board?: never; visual?: never }
  | { board: string; work?: never; visual?: never }
  | { visual: string; work?: never; board?: never };

export function saidByUser(event: Partial<TurnFrom>): boolean {
  return event.work === undefined && event.board === undefined && event.visual === undefined;
}

export type ActionClosedBy = 'person' | 'words' | 'timeout' | 'abort';

export interface PastAction {
  actionId: string;
  kind: ActionKind;
  question: string;
  options: ActionOption[];
  detail?: string;
  choice: string | null;
  by: ActionClosedBy;
  at: string;
}

export type JarvisEvent =
  | ({ type: 'turn-start'; turnId: string; text: string } & Partial<TurnFrom>)
  | ({ type: 'turn-add'; turnId: string; text: string } & Partial<TurnFrom>)
  | { type: 'text-delta'; turnId: string; text: string }
  | { type: 'text-end'; turnId: string }
  | { type: 'snippet'; turnId: string; text: string }
  | {
      type: 'visual';
      turnId: string | null;
      visualId: string;
      title: string;
      html: string;
      space?: string;
      hosts?: string[];
    }
  | { type: 'visual-closed'; visualId: string }
  | { type: 'space-closed'; space: string }
  | { type: 'space-deleted'; space: string }
  | { type: 'moved'; from: string; to: string; piece?: number }
  | { type: 'tool'; turnId: string; phase: 'start' | 'end'; name: string; label?: string }
  | { type: 'reaction'; turnId: string; emoji: string }
  | { type: 'status'; model: ModelInfo | null; context: ContextUse | null }
  | ({
      type: 'action';
      turnId: string | null;
      actionId: string;
      spoken: string;
      workId?: string;
      stays?: true;
    } & ActionRequest)
  | { type: 'action-retry'; actionId: string; heard: string; message: string }
  | { type: 'action-closed'; actionId: string; choice: string | null; by: ActionClosedBy; heard?: string }
  | { type: 'notice'; kind: NoticeKind; message: string; url?: string }
  | { type: 'cleared' }
  | { type: 'turn-end'; turnId: string; reason: TurnEndReason }
  | WorkEvent;

export type StoredEvent = JarvisEvent & { seq: number; at: string };

export type VisualMethod = 'snapshot' | 'query' | 'act';

export type LiveEvent =
  | {
      type: 'visual-call';
      callId: string;
      visualId: string;
      method: VisualMethod;
      input: unknown;
    }
  | { type: 'open-settings' }
  | { type: 'close-space'; space: string }
  | { type: 'mute'; turnId: string | null }
  | ({ type: 'voice-call'; callId: string } & VoiceCall)
  | { type: 'language'; language: Language }
  | { type: 'inbox' };

export interface AddedServer {
  name: string;
  type: 'http' | 'sse' | 'stdio';
  url?: string;
  headers?: Record<string, string>;
  secretHeaders?: string[];
  secretsAt?: number;
  command?: string;
  args?: string[];
  env?: string[];
  allowed?: string[];
}

export interface PluginServerView {
  name: string;
  plugin: string;
  allowed: string[];
}

export interface SettingsView {
  mcpServers: AddedServer[];
  pluginServers: PluginServerView[];
  plugins: string[];
  skills: { name: string; description: string }[];
  variables: { name: string; setAt: number }[];
}
