import { ALLOW, ALWAYS, DENY, permissionOptions } from '../answers.ts';
import type { ActionRequest } from '../events.ts';
import type { Words } from '../words/index.ts';
import type { OutsideRule } from './outside-commands.ts';

const MAX = 120;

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

export function permissionRequest(toolName: string, toolInput: unknown, w: Words): ActionRequest {
  const request: ActionRequest = {
    kind: 'permission',
    question: permissionQuestion(toolName, toolInput, w),
    options: permissionOptions(w),
  };
  const input = (toolInput && typeof toolInput === 'object' ? toolInput : {}) as Record<string, unknown>;
  if (toolName === 'Bash' && typeof input.command === 'string' && input.command.trim()) {
    const command = input.command.trim();
    request.detail = command.length > MAX_COMMAND ? `${command.slice(0, MAX_COMMAND - 1)}…` : command;
    request.say = w.ask(w.step.runCommand(null));
  }
  return request;
}

const MAX_COMMAND = 4000;

export interface OutsideChoice {
  id: string;
  rule: OutsideRule;
}

export function outsideChoices(rules: readonly OutsideRule[]): OutsideChoice[] {
  let wider = 0;
  return rules.map((rule) => ({ id: rule.more ? `${ALWAYS}-${(wider += 1)}` : ALWAYS, rule }));
}

export function outsideRequest(toolInput: unknown, w: Words, choices: readonly OutsideChoice[] = []): ActionRequest {
  const input = (toolInput && typeof toolInput === 'object' ? toolInput : {}) as Record<string, unknown>;
  const text = (key: string) => (typeof input[key] === 'string' ? shorten(input[key] as string) : null);
  const command = typeof input.command === 'string' ? input.command.trim() : '';
  const exact = choices.some((choice) => !choice.rule.more);
  return {
    kind: 'permission',
    question: w.ask(w.step.runOutside(text('description') ?? text('command'))),
    options: [
      { id: ALLOW, label: w.allow },
      ...choices.map((choice) => ({
        id: choice.id,
        label: choice.rule.more ? w.alwaysAllowCommand(choice.rule.command) : w.alwaysAllow,
      })),
      { id: DENY, label: w.deny },
    ],
    detail: [
      w.outsideSandbox,
      exact ? w.outsideAlwaysExact : '',
      command.length > MAX_COMMAND ? `${command.slice(0, MAX_COMMAND - 1)}…` : command,
    ]
      .filter(Boolean)
      .join('\n\n'),
    say: w.ask(w.step.runOutside(null)),
  };
}

export function blockedMessage(toolName: string, toolInput: unknown, w: Words): string {
  return w.blocked(permissionStep(toolName, toolInput, w));
}

export interface ToolQuestion {
  text: string;
  request: ActionRequest;
}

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
