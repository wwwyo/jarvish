// Turns what Claude Code asks into plain questions for the owner: a permission request into one sentence
// answered with allow or not, and AskUserQuestion into questions with options. The tool's name and raw input
// stay out of the sentences.
import { permissionOptions } from '../answers.ts';
import type { AskRequest } from '../events.ts';
import type { Words } from '../words/index.ts';

const MAX = 120;

/** The step a tool call takes, in a few words without the question (「ファイル a.md を書き換えます」). */
export function permissionStep(toolName: string, toolInput: unknown, w: Words): string {
  const input = (toolInput && typeof toolInput === 'object' ? toolInput : {}) as Record<string, unknown>;
  const text = (key: string) => (typeof input[key] === 'string' ? shorten(input[key] as string) : null);

  switch (toolName) {
    case 'Bash':
      return w.step.runCommand(text('description') ?? text('command'));
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return w.step.writeFile(text('file_path') ?? text('notebook_path'));
    case 'WebFetch':
      return w.step.readPage(hostOf(input.url));
    case 'WebSearch':
      return w.step.searchWeb;
    case 'REPL':
      return w.step.writeCode;
    default:
      return w.step.callTool(toolName.replace(/^mcp__/, '').split('__'));
  }
}

export function permissionQuestion(toolName: string, toolInput: unknown, w: Words): string {
  return w.ask(permissionStep(toolName, toolInput, w));
}

/** Code Mode's one-time question, asked of the owner when Claude Code first starts with it. */
export function codeModeQuestion(w: Words): AskRequest {
  return { kind: 'permission', question: w.ask(w.step.codeMode), options: permissionOptions(w) };
}

/** Claude Code's question the first time it starts in Jarvis's work folder: may it read and run files there. */
export function trustQuestion(folder: string, w: Words): AskRequest {
  return { kind: 'permission', question: w.ask(w.step.trustFolder(folder)), options: permissionOptions(w) };
}

/** What the person is told when auto mode's classifier stopped a step. */
export function blockedMessage(toolName: string, toolInput: unknown, w: Words): string {
  return w.blocked(permissionStep(toolName, toolInput, w));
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
