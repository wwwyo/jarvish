import { z } from 'zod';

import type { FormValues } from './answers.ts';
import type { ActionRequest } from './events.ts';
import type { McpServerEntry } from './extensions.ts';
import type { Words } from './words/index.ts';

export type AfterForm =
  { kind: 'variables' } | { kind: 'server'; entry: McpServerEntry; letGo: boolean } | { kind: 'api-key' };

export type FinishForm = (after: AfterForm, values: FormValues, w: Words) => Promise<string | null>;

export interface StandingForm {
  actionId: string;
  conversationId: string;
  request: ActionRequest;
  after: AfterForm;
}

export const STANDING_FORMS = 'standing-forms';

export const STANDING =
  'The card stays among the user’s actions until they answer it, and Jarvis does it then. Do not ask again or wait for it.';

const standingForms = z.array(
  z.object({
    actionId: z.string(),
    conversationId: z.string(),
    request: z.custom<ActionRequest>((value) => typeof value === 'object' && value !== null),
    after: z.custom<AfterForm>(
      (value) =>
        typeof value === 'object' &&
        value !== null &&
        ['variables', 'server', 'api-key'].includes((value as { kind?: unknown }).kind as string),
    ),
  }),
);

export function readStandingForms(stored: string | null): StandingForm[] {
  if (stored === null) return [];
  try {
    const parsed = standingForms.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}
