// Reads the person's words with Jev (TypeSafe AI) when the plain word lists in answers.ts cannot tell which
// option they picked: 「いや、それでいいよ」, an answer the speech-to-text got half wrong, or an option said in
// other words. Jev picks one of the options with a calibrated confidence; a low confidence is no answer, so
// the words go on to Jarvis as something the person said. Allowing a step needs more confidence than anything else.
//
// The key comes from TYPESAFE_API_KEY. What is sent: the words heard and the options. A permission question's
// own text (a command, a file path) is not sent.
import { ALLOW, ALWAYS } from './answers.ts';
import type { AskRequest } from './events.ts';

const URL_SYSTEM_ONE = 'https://api.typesafe.ai/v1/systemone';
const MODEL = 'jev-latest';
const UNCLEAR = 'unclear';
/** Allowing a step on a guess is the one mistake that cannot be taken back. */
const ALLOW_CONFIDENCE = 0.9;
const PICK_CONFIDENCE = 0.7;
const TIMEOUT_MS = 4_000;

export type AnswerReader = (request: AskRequest, words: string) => Promise<string | null>;

export interface JevOptions {
  apiKey: string;
  fetch?: typeof fetch;
}

/** An answer reader that asks Jev. Resolves null when Jev is unsure, says unclear, or cannot be reached. */
export function jevReader(options: JevOptions): AnswerReader {
  const send = options.fetch ?? fetch;
  return async (request, words) => {
    // Criteria are keyed by option id; the label is what the person sees and hears.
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
        headers: { 'content-type': 'application/json', authorization: `Bearer ${options.apiKey}` },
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
