// Passes Jarvis's calls to the visuals on the panel and their answers back (wrapper/visuals.ts). Each drawn
// visual registers its frame here; a call for a visual that is not drawn is answered as such at once.
import type { LiveEvent, VisualMethod } from '../wrapper/events.ts';
import type { WrapperClient } from './wrapper.ts';

export type FrameAnswer = { result: unknown } | { error: string };
export type FrameCall = (method: VisualMethod, input: unknown) => Promise<FrameAnswer>;

/** A frame's answer is cut to this size before it reaches Jarvis anyway. */
const MAX_ANSWER = 200_000;

export class VisualBridge {
  readonly #client: WrapperClient;
  readonly #frames = new Map<string, FrameCall>();

  constructor(client: WrapperClient) {
    this.#client = client;
  }

  /** A visual's frame is ready for calls. Returns the function that takes it off. */
  register(visualId: string, call: FrameCall): () => void {
    this.#frames.set(visualId, call);
    return () => {
      if (this.#frames.get(visualId) === call) this.#frames.delete(visualId);
    };
  }

  async handle(event: LiveEvent): Promise<void> {
    if (event.type !== 'visual-call') return;
    const frame = this.#frames.get(event.visualId);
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

  changes(visualId: string, changes: unknown[]): void {
    void this.#client.visualChanges(visualId, changes).catch(() => undefined);
  }
}

/** The length of the value as JSON, or null when it is not plain data (the frame is the visual's own code). */
function sizeOf(value: unknown): number | null {
  try {
    return JSON.stringify(value ?? null).length;
  } catch {
    return null;
  }
}
