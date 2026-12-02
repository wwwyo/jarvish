// Turns what Claude Code asks into plain questions for the owner: a permission request into one sentence
// answered with allow or not, and AskUserQuestion into questions with options. The tool's name and raw input
// stay out of the sentences.
import { PERMISSION_OPTIONS } from '../answers.ts';
import type { AskRequest } from '../events.ts';

const MAX = 120;

export function permissionQuestion(toolName: string, toolInput: unknown): string {
  const input = (toolInput && typeof toolInput === 'object' ? toolInput : {}) as Record<string, unknown>;
  const text = (key: string) => (typeof input[key] === 'string' ? shorten(input[key] as string) : null);

  switch (toolName) {
    case 'Bash': {
      const what = text('description') ?? text('command');
      return what ? `コマンドを実行します（${what}）。いいですか？` : 'コマンドを実行します。いいですか？';
    }
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit': {
      const path = text('file_path') ?? text('notebook_path');
      return path ? `ファイル ${path} を書き換えます。いいですか？` : 'ファイルを書き換えます。いいですか？';
    }
    case 'WebFetch': {
      const host = hostOf(input.url);
      return host ? `${host} のページを読みます。いいですか？` : 'Web のページを読みます。いいですか？';
    }
    case 'WebSearch':
      return 'Web を検索します。いいですか？';
    case 'REPL':
      return 'コードを書いて道具を使います。いいですか？';
    default:
      return `${toolName.replace(/^mcp__/, '').replace(/__/g, ' の ')} を使います。いいですか？`;
  }
}

/** Code Mode's one-time question, asked of the owner when Claude Code first starts with it. */
export const CODE_MODE_QUESTION: AskRequest = {
  kind: 'permission',
  question: 'Claude Code のコードモード（試験的な機能）をオンにします。いいですか？',
  options: PERMISSION_OPTIONS,
};

/** Claude Code's question the first time it starts in Jarvis's work folder: may it read and run files there. */
export function trustQuestion(folder: string): AskRequest {
  return {
    kind: 'permission',
    question: `Jarvis の作業フォルダ ${folder} を Claude Code が使えるようにします（初回だけの確認です）。いいですか？`,
    options: PERMISSION_OPTIONS,
  };
}

/** What the person is told when auto mode's classifier stopped a step. */
export function blockedMessage(toolName: string, toolInput: unknown): string {
  const step = permissionQuestion(toolName, toolInput).replace(/。いいですか？$/, '');
  return `「${step}」は自動モードの安全確認で止められました。`;
}

/** One AskUserQuestion question: its own text (the key of its answer) and how it is asked. */
export interface ToolQuestion {
  text: string;
  request: AskRequest;
}

/**
 * The questions of an AskUserQuestion call, or null when the input is not that shape. Several picks
 * (multiSelect) are asked as one pick for now.
 */
export function toolQuestions(toolInput: unknown): ToolQuestion[] | null {
  const input = (toolInput && typeof toolInput === 'object' ? toolInput : {}) as Record<string, unknown>;
  if (!Array.isArray(input.questions) || input.questions.length === 0) return null;
  const questions: ToolQuestion[] = [];
  for (const raw of input.questions) {
    const item = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    if (typeof item.question !== 'string' || !Array.isArray(item.options)) return null;
    const options = item.options
      .map((option) => (option && typeof option === 'object' ? (option as Record<string, unknown>).label : null))
      .filter((label): label is string => typeof label === 'string' && label.trim().length > 0)
      .map((label, index) => ({ id: `option-${index + 1}`, label }));
    if (options.length === 0) return null;
    questions.push({ text: item.question, request: { kind: 'question', question: shorten(item.question), options } });
  }
  return questions;
}

function shorten(value: string): string {
  const oneLine = value.replace(/\s+/g, ' ').trim();
  return oneLine.length > MAX ? `${oneLine.slice(0, MAX - 1)}…` : oneLine;
}

function hostOf(url: unknown): string | null {
  if (typeof url !== 'string') return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}
