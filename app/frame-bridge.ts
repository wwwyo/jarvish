import type { IframeFetch, IframeFetched, IframeMethod } from './frame-iframe.ts';
import type { FrameCallEvent } from './spaces.ts';
import type { WrapperClient } from './wrapper.ts';

export type IframeAnswer = { result: unknown } | { error: string };
export type IframeCall = (method: IframeMethod, input: unknown) => Promise<IframeAnswer>;

const MAX_ANSWER = 200_000;
const DRAW_WAIT_MS = 10_000;

export class FrameBridge {
  readonly #client: WrapperClient;
  readonly #space: string;
  readonly #iframes = new Map<string, IframeCall>();
  readonly #drawing = new Map<string, Set<(call: IframeCall) => void>>();
  readonly #handled = new Set<string>();

  constructor(client: WrapperClient, space: string) {
    this.#client = client;
    this.#space = space;
  }

  register(frameId: string, call: IframeCall): () => void {
    this.#iframes.set(frameId, call);
    for (const drawn of this.#drawing.get(frameId) ?? []) drawn(call);
    this.#drawing.delete(frameId);
    return () => {
      if (this.#iframes.get(frameId) === call) this.#iframes.delete(frameId);
    };
  }

  async at(frameId: string, point: { x: number; y: number }): Promise<unknown> {
    const iframe = this.#iframes.get(frameId);
    if (!iframe) return null;
    const answer = await iframe('at', point).catch(() => null);
    return answer && 'result' in answer ? answer.result : null;
  }

  async handle(event: FrameCallEvent): Promise<void> {
    if (event.space !== this.#space || this.#handled.has(event.callId)) return;
    this.#handled.add(event.callId);
    const iframe = this.#iframes.get(event.frameId) ?? (await this.#drawn(event.frameId));
    let answer: IframeAnswer = iframe
      ? await iframe(event.method, event.input).catch((error: unknown) => ({ error: String(error) }))
      : { error: 'This frame is not drawn in its space.' };
    if ('result' in answer) {
      const size = sizeOf(answer.result);
      if (size === null) answer = { error: "The frame's answer could not be read." };
      else if (size > MAX_ANSWER) answer = { error: "The frame's answer is too large. Narrow it with frame_query." };
    }
    await this.#client.answerFrameCall(event.callId, answer).catch(() => false);
  }

  #drawn(frameId: string): Promise<IframeCall | null> {
    return new Promise((resolve) => {
      const waiting = this.#drawing.get(frameId) ?? new Set();
      const drawn = (call: IframeCall | null) => {
        clearTimeout(timer);
        waiting.delete(drawn);
        resolve(call);
      };
      const timer = setTimeout(() => drawn(null), DRAW_WAIT_MS);
      waiting.add(drawn);
      this.#drawing.set(frameId, waiting);
    });
  }

  async fetch(frameId: string, { id, ...request }: IframeFetch): Promise<IframeFetched> {
    const fetched = await this.#client.frameFetch(this.#space, frameId, request).catch(() => null);
    if (fetched === null) return { id, error: 'Jarvis did not answer the request.' };
    if (!fetched.ok) return { id, error: fetched.message };
    const { status, statusText, headers, body } = fetched;
    return { id, status, statusText, headers, body };
  }

  changes(frameId: string, changes: unknown[]): void {
    void this.#client.frameChanges(this.#space, frameId, changes).catch(() => undefined);
  }

  errors(frameId: string, errors: string[]): void {
    void this.#client.frameErrors(this.#space, frameId, errors).catch(() => undefined);
  }
}

function sizeOf(value: unknown): number | null {
  try {
    return JSON.stringify(value ?? null).length;
  } catch {
    return null;
  }
}
