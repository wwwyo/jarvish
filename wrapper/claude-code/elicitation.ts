// An MCP server's request for input mid-task (an MCP elicitation, the SDK's onElicitation), turned into
// questions on the card that a click or plain words answer. A page to open (mode url, usually a sign-in) is one
// permission question. A form is asked field by field: a yes-or-no field with はい／いいえ, a field with set choices
// with those choices, and a form with no field is one permission question. Whatever must be typed (free text, a
// number) cannot be answered by voice yet, so such a form is turned down. Every question can turn the whole
// request down. The server's own words are shown on the card as they are, never spoken in its place.
import { ALLOW, permissionOptions } from '../answers.ts';
import type { AskOption, AskRequest } from '../events.ts';
import type { Words } from '../words/index.ts';

/** The most fields of one form asked; a form that needs more is turned down. */
export const MAX_FIELDS = 6;
/** The most choices of one field shown; a field with more is not one the card can answer. */
const MAX_CHOICES = 8;
/** The longest of the server's words shown on the card. */
const MAX_MESSAGE = 1000;
/** The option id that turns the whole request down. */
const DECLINE = '__decline';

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

/** One question of a form: the property it fills (null for the form with no field) and each option's value. */
export interface FieldStep {
  key: string | null;
  request: AskRequest;
  values: Map<string, unknown>;
}

export type ElicitationSteps =
  | { kind: 'page'; url: string; request: AskRequest }
  | { kind: 'form'; fields: FieldStep[] }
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
  if (fields === null || fields.length > MAX_FIELDS) return { kind: 'refuse', message: w.elicit.typing(label) };
  if (fields.length === 0) {
    return {
      kind: 'form',
      fields: [
        {
          key: null,
          request: {
            kind: 'permission',
            question: w.ask(w.step.answerServer(label)),
            options: permissionOptions(w),
            ...(elicitation.message ? { detail: elicitation.message } : {}),
          },
          values: new Map([[ALLOW, true]]),
        },
      ],
    };
  }
  return {
    kind: 'form',
    fields: fields.map((field, index) => {
      const options: AskOption[] = [
        ...field.choices.map((choice, at) => ({ id: `c${at}`, label: choice.label })),
        { id: DECLINE, label: w.elicit.decline },
      ];
      const request: AskRequest = {
        kind: 'question',
        question: w.elicit.field(label, field.label),
        options,
        // The server's own words once, with its first question.
        ...(index === 0 && elicitation.message ? { detail: elicitation.message } : {}),
      };
      return {
        key: field.key,
        request,
        values: new Map(field.choices.map((choice, at) => [`c${at}`, choice.value])),
      };
    }),
  };
}

interface FormField {
  key: string;
  label: string;
  choices: { label: string; value: unknown }[];
}

/**
 * The fields the card can ask, in order. Null when a required field must be typed. A field that is not required
 * and must be typed is left out (the server gets no value for it).
 */
export function formFields(schema: unknown, w: Words): FormField[] | null {
  if (!schema || typeof schema !== 'object') return [];
  const { properties, required } = schema as Record<string, unknown>;
  if (!properties || typeof properties !== 'object') return [];
  const needed = new Set(Array.isArray(required) ? required.filter((key) => typeof key === 'string') : []);
  const fields: FormField[] = [];
  for (const [key, raw] of Object.entries(properties as Record<string, unknown>)) {
    const property = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const label = text(property.title) ?? text(property.description) ?? key;
    const choices = choicesOf(property, w);
    if (choices === null || choices.length === 0 || choices.length > MAX_CHOICES) {
      if (needed.has(key)) return null;
      continue;
    }
    fields.push({ key, label, choices });
  }
  return fields;
}

/** The choices of a field, or null when it must be typed. */
function choicesOf(property: Record<string, unknown>, w: Words): { label: string; value: unknown }[] | null {
  if (property.type === 'boolean') {
    return [
      { label: w.elicit.yes, value: true },
      { label: w.elicit.no, value: false },
    ];
  }
  if (property.type !== 'string') return null;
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
