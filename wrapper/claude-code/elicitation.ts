// An MCP server's request for input mid-task (an MCP elicitation, the SDK's onElicitation), turned into one card
// that a click answers. A page to open (mode url, usually a sign-in) is one permission question. A form is one form
// card with every field on it: text and numbers typed, a yes-or-no and set choices picked. Words can only turn it
// down: what is asked is filled in on the card. A form with no field is one permission question. A field the card
// cannot take (several picks) turns the form down when it is required and is left out otherwise. The server's own
// words are shown on the card as they are, never spoken in its place.
import { ALLOW, DENY, type FormValues, permissionOptions } from '../answers.ts';
import type { AskField, AskOption, AskRequest } from '../events.ts';
import type { Words } from '../words/index.ts';

/** The most fields of one form asked; a form that needs more is turned down. */
export const MAX_FIELDS = 10;
/** The most choices of one field shown; a field with more is not one the card can answer. */
const MAX_CHOICES = 8;
/** The longest of the server's words shown on the card. */
const MAX_MESSAGE = 1000;
/** The option id that sends what was filled in. */
export const SEND = 'send';

export interface Elicitation {
  server: string;
  message: string;
  mode: 'form' | 'url';
  url?: string;
  schema?: unknown;
}

/** An MCP server's request as the SDK gives it (`onElicitation`). */
export interface ElicitationInput {
  serverName?: unknown;
  message?: unknown;
  mode?: unknown;
  url?: unknown;
  requestedSchema?: unknown;
}

/** The SDK's request as an elicitation, or null when it names no server. */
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
  | { kind: 'page'; url: string; request: AskRequest }
  | { kind: 'form'; request: AskRequest; fields: FormField[] }
  | { kind: 'refuse'; message: string };

/** How the request is asked; `label` is what the owner calls the server. */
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

/** What the server gets of the card: each field filled in, as its schema types it. Null when the form was not sent. */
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

/** One field of a form, as the card asks it. */
export interface FormField {
  key: string;
  label: string;
  hint?: string;
  required: boolean;
  type: 'text' | 'number' | 'integer' | 'choice';
  /** A choice field's choices; picked on the card as c0, c1… */
  choices: { label: string; value: unknown }[];
}

function askField(field: FormField): AskField {
  const choices: AskOption[] = field.choices.map((choice, at) => ({ id: `c${at}`, label: choice.label }));
  return {
    id: field.key,
    label: field.label,
    type: field.type === 'integer' ? 'number' : field.type,
    ...(field.required ? { required: true } : {}),
    ...(choices.length > 0 ? { choices } : {}),
    ...(field.hint ? { hint: field.hint } : {}),
  };
}

/**
 * The fields the card can ask, in order. Null when a required field is one the card cannot take. One that is not
 * required and cannot be taken is left out (the server gets no value for it).
 */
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

/** The choices of a field, or null when they cannot be read. */
function choicesOf(property: Record<string, unknown>, w: Words): { label: string; value: unknown }[] | null {
  if (property.type === 'boolean') {
    return [
      { label: w.elicit.yes, value: true },
      { label: w.elicit.no, value: false },
    ];
  }
  // MCP's titled choices (oneOf with const and title), or a plain enum with its optional enumNames.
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

/** The page's address when it is https, else null (a page to sign in on is never opened over plain http). */
function httpsUrl(value: unknown): URL | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname ? url : null;
  } catch {
    return null;
  }
}
