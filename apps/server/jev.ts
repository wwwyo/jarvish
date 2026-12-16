import { ALLOW, ALWAYS } from './answers.ts';
import type { ActionRequest } from './events.ts';

const URL_SYSTEM_ONE = 'https://api.typesafe.ai/v1/systemone';
const MODEL = 'jev-latest';
const UNCLEAR = 'unclear';
const ALLOW_CONFIDENCE = 0.9;
const PICK_CONFIDENCE = 0.7;
const TIMEOUT_MS = 4_000;

export type AnswerReader = (request: ActionRequest, words: string) => Promise<string | null>;

export interface JevOptions {
  readKey(): Promise<string | null>;
  fetch?: typeof fetch;
}

export function jevReader(options: JevOptions): AnswerReader {
  const send = options.fetch ?? fetch;
  return async (request, words) => {
    const key = await options.readKey().catch(() => null);
    if (!key) return null;
    const criteria: Record<string, string> = {};
    for (const option of request.options) criteria[option.id] = option.label;
    criteria[UNCLEAR] = 'The words do not clearly pick exactly one of the other options, or are about something else.';
    const asked =
      request.kind === 'permission'
        ? 'Jarvis asked the owner whether it may take a step: allow it or not.'
        : request.question;
    try {
      const response = await send(URL_SYSTEM_ONE, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: MODEL,
          state: { question: asked, heard: words },
          questions: {
            answer: {
              type: 'choice',
              instructions:
                'The user was asked `question` and answered with `heard` (Japanese speech-to-text, which may have errors). Which option did they pick?',
              criteria,
            },
          },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) {
        console.error(`[jarvis] Jev answered HTTP ${response.status}`);
        return null;
      }
      const body = (await response.json()) as { answers?: { answer?: { choice?: unknown; confidence?: unknown } } };
      const choice = body.answers?.answer?.choice;
      const confidence = body.answers?.answer?.confidence;
      if (typeof choice !== 'string' || typeof confidence !== 'number') return null;
      if (choice === UNCLEAR || !request.options.some((option) => option.id === choice)) return null;
      const needed =
        request.kind === 'permission' && (choice === ALLOW || choice === ALWAYS) ? ALLOW_CONFIDENCE : PICK_CONFIDENCE;
      return confidence >= needed ? choice : null;
    } catch (error) {
      console.error('[jarvis] Jev could not be reached:', error instanceof Error ? error.message : error);
      return null;
    }
  };
}
