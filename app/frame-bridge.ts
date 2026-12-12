import type { FrameMethod, LiveEvent } from '../wrapper/events.ts';
import type { IframeFetch, IframeFetched } from './frame-iframe.ts';
import type { WrapperClient } from './wrapper.ts';

export type IframeAnswer = { result: unknown } | { error: string };
export type IframeCall = (method: FrameMethod, input: unknown) => Promise<IframeAnswer>;

const MAX_ANSWER = 200_000;

export class FrameBridge {
  readonly #client: WrapperClient;
  readonly #owns: (frameId: string) => boolean;
  readonly #iframes = new Map<string, IframeCall>();

  constructor(client: WrapperClient, owns: (frameId: string) => boolean = () => true) {
    this.#client = client;
    this.#owns = owns;
  }

  register(frameId: string, call: IframeCall): () => void {
    this.#iframes.set(frameId, call);
    return () => {
      if (this.#iframes.get(frameId) === call) this.#iframes.delete(frameId);
    };
  }

  async handle(event: LiveEvent): Promise<void> {
    if (event.type !== 'frame-call') return;
    const iframe = this.#iframes.get(event.frameId);
    if (!iframe && !this.#owns(event.frameId)) return;
    let answer: IframeAnswer = iframe
      ? await iframe(event.method, event.input).catch((error: unknown) => ({ error: String(error) }))
      : { error: 'この図はパネルに描かれていません。' };
    if ('result' in answer) {
      const size = sizeOf(answer.result);
      if (size === null) answer = { error: '図の答えを読めませんでした。' };
      else if (size > MAX_ANSWER) answer = { error: '図の答えが大きすぎます。frame_query で絞ってください。' };
    }
    await this.#client.answerFrameCall(event.callId, answer).catch(() => false);
  }

  async fetch(frameId: string, { id, ...request }: IframeFetch): Promise<IframeFetched> {
    const fetched = await this.#client.frameFetch(frameId, request).catch(() => null);
    if (fetched === null) return { id, error: 'Jarvis did not answer the request.' };
    if (!fetched.ok) return { id, error: fetched.message };
    const { status, statusText, headers, body } = fetched;
    return { id, status, statusText, headers, body };
  }

  changes(frameId: string, changes: unknown[]): void {
    void this.#client.frameChanges(frameId, changes).catch(() => undefined);
  }

  errors(frameId: string, errors: string[]): void {
    void this.#client.frameErrors(frameId, errors).catch(() => undefined);
  }
}

function sizeOf(value: unknown): number | null {
  try {
    return JSON.stringify(value ?? null).length;
  } catch {
    return null;
  }
}
