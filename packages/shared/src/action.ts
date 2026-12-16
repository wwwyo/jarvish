export const ALLOW = 'allow';
export const DENY = 'deny';
export const ALWAYS = 'always';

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
}

export const MAX_FIELD_VALUE = 4000;
const NUMBER = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export type FormValues = Record<string, string>;

export function formValues(
  request: ActionRequest,
  choice: string,
  values: Readonly<Record<string, unknown>> = {},
): FormValues | null {
  const fields = request.fields ?? [];
  const byId = new Map(fields.map((field) => [field.id, field]));
  if (Object.keys(values).some((id) => !byId.has(id))) return null;
  if (choice === DENY) return {};
  const sent: FormValues = {};
  for (const field of fields) {
    const raw = values[field.id];
    if (raw !== undefined && typeof raw !== 'string') return null;
    const value = (raw ?? '').trim();
    if (value === '') {
      if (field.required) return null;
      continue;
    }
    if (!fieldTakes(field, value)) return null;
    sent[field.id] = value;
  }
  return sent;
}

function fieldTakes(field: ActionField, value: string): boolean {
  if (value.length > MAX_FIELD_VALUE) return false;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  if (field.type === 'number') return NUMBER.test(value) && Number.isFinite(Number(value));
  if (field.type === 'choice') return (field.choices ?? []).some((option) => option.id === value);
  return true;
}
