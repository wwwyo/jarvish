export const MAX_MESSAGE = 64 * 1024 * 1024;

export const MAX_TO_CHROME = 1024 * 1024;

const HEAD = 4;

export function encodeMessage(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  const head = Buffer.alloc(HEAD);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

export class MessageReader {
  readonly #take: (message: unknown) => void;
  readonly #max: number;
  #buffered: Buffer = Buffer.alloc(0);
  #broken = false;

  constructor(take: (message: unknown) => void, max: number = MAX_MESSAGE) {
    this.#take = take;
    this.#max = max;
  }

  get broken(): boolean {
    return this.#broken;
  }

  push(chunk: Buffer): void {
    if (this.#broken) return;
    this.#buffered = this.#buffered.length === 0 ? chunk : Buffer.concat([this.#buffered, chunk]);
    while (this.#buffered.length >= HEAD) {
      const length = this.#buffered.readUInt32LE(0);
      if (length > this.#max) {
        this.#broken = true;
        this.#buffered = Buffer.alloc(0);
        return;
      }
      if (this.#buffered.length < HEAD + length) return;
      const body = this.#buffered.subarray(HEAD, HEAD + length);
      this.#buffered = this.#buffered.subarray(HEAD + length);
      let message: unknown;
      try {
        message = JSON.parse(body.toString('utf8'));
      } catch {
        continue;
      }
      this.#take(message);
    }
  }
}
