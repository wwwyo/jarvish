import {
  type ActionField,
  type ActionOption,
  type ActionRequest,
  ALLOW,
  DENY,
  type FormValues,
} from '@navie/shared/action.ts';

import { permissionOptions } from './answers.ts';
import type { NoticeKind } from './events.ts';
import type { ActionAnswer } from './harness.ts';
import type { Words } from './words/index.ts';

export const MAX_FIELDS = 10;
const MAX_CHOICES = 8;
const MAX_MESSAGE = 1000;
export const SEND = 'send';

export interface Elicitation {
  server: string;
  message: string;
  mode: 'form' | 'url';
  url?: string;
  schema?: unknown;
}

export interface ElicitationInput {
  serverName?: unknown;
  message?: unknown;
  mode?: unknown;
  url?: unknown;
  requestedSchema?: unknown;
}

export function elicitationOf(request: ElicitationInput): Elicitation | null {
  const server = typeof request.serverName === 'string' ? request.serverName : '';
  if (!server) return null;
  const message = typeof request.message === 'string' ? request.message : '';
  const mode = request.mode === 'url' ? 'url' : 'form';
  return {
    server,
    message: message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE - 1)}…` : message,
    mode,
    ...(typeof request.url === 'string' ? { url: request.url } : {}),
    ...(request.requestedSchema !== undefined ? { schema: request.requestedSchema } : {}),
  };
}

export type ElicitationSteps =
  | { kind: 'page'; url: string; request: ActionRequest }
  | { kind: 'form'; request: ActionRequest; fields: FormField[] }
  | { kind: 'refuse'; message: string };

export function elicitationSteps(elicitation: Elicitation, label: string, w: Words): ElicitationSteps {
  if (elicitation.mode === 'url') {
    const url = httpsUrl(elicitation.url);
    if (!url) return { kind: 'refuse', message: w.elicit.notHttps(label) };
    return {
      kind: 'page',
      url: url.href,
      request: {
        kind: 'permission',
        question: w.ask(w.step.openServerPage(label, url.host)),
        options: permissionOptions(w),
        detail: [elicitation.message, url.href].filter(Boolean).join('\n'),
      },
    };
  }

  const fields = formFields(elicitation.schema, w);
  if (fields === null || fields.length > MAX_FIELDS) return { kind: 'refuse', message: w.elicit.unsupported(label) };
  const detail = elicitation.message ? { detail: elicitation.message } : {};
  if (fields.length === 0) {
    return {
      kind: 'form',
      fields,
      request: {
        kind: 'permission',
        question: w.ask(w.step.answerServer(label)),
        options: permissionOptions(w),
        ...detail,
      },
    };
  }
  return {
    kind: 'form',
    fields,
    request: {
      kind: 'question',
      question: w.elicit.form(label),
      options: [
        { id: SEND, label: w.elicit.send },
        { id: DENY, label: w.elicit.decline },
      ],
      ...detail,
      fields: fields.map(askField),
    },
  };
}

export function elicitationContent(
  fields: readonly FormField[],
  choice: string | null,
  values: FormValues,
): Record<string, unknown> | null {
  if (choice !== SEND && !(fields.length === 0 && choice === ALLOW)) return null;
  const content: Record<string, unknown> = {};
  for (const field of fields) {
    const value = values[field.key];
    if (value === undefined) continue;
    if (field.type === 'number') content[field.key] = Number(value);
    else if (field.type === 'integer') content[field.key] = Math.trunc(Number(value));
    else if (field.type === 'choice') {
      const picked = field.choices[Number(value.slice(1))];
      if (picked === undefined) return null;
      content[field.key] = picked.value;
    } else content[field.key] = value;
  }
  return content;
}

export interface FormField {
  key: string;
  label: string;
  hint?: string;
  required: boolean;
  type: 'text' | 'number' | 'integer' | 'choice';
  choices: { label: string; value: unknown }[];
}

function askField(field: FormField): ActionField {
  const choices: ActionOption[] = field.choices.map((choice, at) => ({ id: `c${at}`, label: choice.label }));
  return {
    id: field.key,
    label: field.label,
    type: field.type === 'integer' ? 'number' : field.type,
    ...(field.required ? { required: true } : {}),
    ...(choices.length > 0 ? { choices } : {}),
    ...(field.hint ? { hint: field.hint } : {}),
  };
}

export function formFields(schema: unknown, w: Words): FormField[] | null {
  if (!schema || typeof schema !== 'object') return [];
  const { properties, required } = schema as Record<string, unknown>;
  if (!properties || typeof properties !== 'object') return [];
  const needed = new Set(Array.isArray(required) ? required.filter((key) => typeof key === 'string') : []);
  const fields: FormField[] = [];
  for (const [key, raw] of Object.entries(properties as Record<string, unknown>)) {
    const property = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const title = text(property.title);
    const description = text(property.description);
    const label = title ?? description ?? key;
    const hint = title && description ? { hint: description } : {};
    const type = typeOf(property);
    const choices = type === 'choice' ? choicesOf(property, w) : [];
    if (
      type === null ||
      choices === null ||
      (type === 'choice' && (choices.length === 0 || choices.length > MAX_CHOICES))
    ) {
      if (needed.has(key)) return null;
      continue;
    }
    fields.push({ key, label, ...hint, required: needed.has(key), type, choices });
  }
  return fields;
}

function typeOf(property: Record<string, unknown>): FormField['type'] | null {
  if (property.type === 'boolean') return 'choice';
  if (property.type === 'number') return 'number';
  if (property.type === 'integer') return 'integer';
  if (property.type !== 'string') return null;
  return Array.isArray(property.oneOf) || Array.isArray(property.enum) ? 'choice' : 'text';
}

function choicesOf(property: Record<string, unknown>, w: Words): { label: string; value: unknown }[] | null {
  if (property.type === 'boolean') {
    return [
      { label: w.elicit.yes, value: true },
      { label: w.elicit.no, value: false },
    ];
  }
  if (Array.isArray(property.oneOf)) {
    const choices = property.oneOf.map((each) => {
      const option = (each && typeof each === 'object' ? each : {}) as Record<string, unknown>;
      const value = text(option.const);
      return value === null ? null : { label: text(option.title) ?? value, value };
    });
    return choices.every((choice) => choice !== null) ? (choices as { label: string; value: unknown }[]) : null;
  }
  if (Array.isArray(property.enum)) {
    const names = Array.isArray(property.enumNames) ? property.enumNames : [];
    const choices = property.enum.map((value, at) =>
      typeof value === 'string' ? { label: text(names[at]) ?? value, value } : null,
    );
    return choices.every((choice) => choice !== null) ? (choices as { label: string; value: unknown }[]) : null;
  }
  return null;
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 200) : null;
}

function httpsUrl(value: unknown): URL | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname ? url : null;
  } catch {
    return null;
  }
}

export interface ElicitationAsker {
  action(request: ActionRequest): Promise<string | null>;
  actionForm?(request: ActionRequest): Promise<ActionAnswer>;
  words(): Words;
  notice(kind: NoticeKind, message: string): void;
  openUrl?(url: string): Promise<boolean>;
}

export type ElicitationAnswer =
  { action: 'accept'; content?: Record<string, unknown> } | { action: 'decline' | 'cancel' };

export async function answerElicitation(
  elicitation: Elicitation | null,
  label: string,
  asker: ElicitationAsker,
): Promise<ElicitationAnswer> {
  if (!elicitation) return { action: 'decline' };
  const w = asker.words();
  const steps = elicitationSteps(elicitation, label, w);
  if (steps.kind === 'refuse') {
    asker.notice('blocked', steps.message);
    return { action: 'decline' };
  }
  if (steps.kind === 'page') {
    const choice = await asker.action(steps.request);
    if (choice === null) return { action: 'cancel' };
    if (choice !== ALLOW) return { action: 'decline' };
    const opened = (await asker.openUrl?.(steps.url).catch(() => false)) ?? false;
    if (!opened) {
      asker.notice('failed', w.elicit.notOpened(label));
      return { action: 'cancel' };
    }
    return { action: 'accept' };
  }
  const answer = asker.actionForm
    ? await asker.actionForm(steps.request)
    : { choice: await asker.action(steps.request) };
  if (answer.choice === null) return { action: 'cancel' };
  const content = elicitationContent(steps.fields, answer.choice, answer.values ?? {});
  if (content === null) return { action: 'decline' };
  return { action: 'accept', content };
}
