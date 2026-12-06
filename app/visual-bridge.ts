import type { LiveEvent, VisualMethod } from '../wrapper/events.ts';
import type { FrameFetch, FrameFetched } from './visual-frame.ts';
import type { WrapperClient } from './wrapper.ts';

export type FrameAnswer = { result: unknown } | { error: string };
export type FrameCall = (method: VisualMethod, input: unknown) => Promise<FrameAnswer>;

const MAX_ANSWER = 200_000;

export class VisualBridge {
  readonly #client: WrapperClient;
  readonly #owns: (visualId: string) => boolean;
  readonly #frames = new Map<string, FrameCall>();

  constructor(client: WrapperClient, owns: (visualId: string) => boolean = () => true) {
    this.#client = client;
    this.#owns = owns;
  }

  register(visualId: string, call: FrameCall): () => void {
    this.#frames.set(visualId, call);
    return () => {
      if (this.#frames.get(visualId) === call) this.#frames.delete(visualId);
    };
  }

  async handle(event: LiveEvent): Promise<void> {
    if (event.type !== 'visual-call') return;
    const frame = this.#frames.get(event.visualId);
    if (!frame && !this.#owns(event.visualId)) return;
    let answer: FrameAnswer = frame
      ? await frame(event.method, event.input).catch((error: unknown) => ({ error: String(error) }))
      : { error: 'この図はパネルに描かれていません。' };
    if ('result' in answer) {
      const size = sizeOf(answer.result);
      if (size === null) answer = { error: '図の答えを読めませんでした。' };
      else if (size > MAX_ANSWER) answer = { error: '図の答えが大きすぎます。visual_query で絞ってください。' };
    }
    await this.#client.answerVisualCall(event.callId, answer).catch(() => false);
  }

  async fetch(visualId: string, { id, ...request }: FrameFetch): Promise<FrameFetched> {
    const fetched = await this.#client.visualFetch(visualId, request).catch(() => null);
    if (fetched === null) return { id, error: 'Jarvis did not answer the request.' };
    if (!fetched.ok) return { id, error: fetched.message };
    const { status, statusText, headers, body } = fetched;
    return { id, status, statusText, headers, body };
  }

  changes(visualId: string, changes: unknown[]): void {
    void this.#client.visualChanges(visualId, changes).catch(() => undefined);
  }

  errors(visualId: string, errors: string[]): void {
    void this.#client.visualErrors(visualId, errors).catch(() => undefined);
  }
}

function sizeOf(value: unknown): number | null {
  try {
    return JSON.stringify(value ?? null).length;
  } catch {
    return null;
  }
}
