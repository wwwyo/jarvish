// The microphone's samples on their way to the listener (src-tauri/src/listen.rs), kept apart from the audio graph
// (voice.ts) so it runs in tests: brought down to the listener's 16 kHz and sent in pieces of about 100 ms.

/** The rate the listener hears at. */
export const LISTEN_RATE = 16_000;

/** Samples sent at once: 100 ms. */
export const PIECE = LISTEN_RATE / 10;

/**
 * Brings a stream of samples down to `LISTEN_RATE`. Each sample out is the mean of the samples in its span, which
 * also takes out most of what lies above the new rate's limit. A rate at or below `LISTEN_RATE` passes as it is.
 */
export class Downsampler {
  readonly #step: number;
  /** Where the next span ends, counted in samples in, from the start of the next piece in. */
  #end: number;
  #sum = 0;
  #count = 0;

  constructor(rate: number) {
    this.#step = rate > LISTEN_RATE ? rate / LISTEN_RATE : 1;
    this.#end = this.#step;
  }

  push(samples: Float32Array): Float32Array {
    if (this.#step === 1) return samples;
    const out = new Float32Array(Math.ceil(samples.length / this.#step) + 1);
    let written = 0;
    for (let i = 0; i < samples.length; i += 1) {
      this.#sum += samples[i] ?? 0;
      this.#count += 1;
      if (i + 1 >= this.#end) {
        out[written] = this.#sum / this.#count;
        written += 1;
        this.#sum = 0;
        this.#count = 0;
        this.#end += this.#step;
      }
    }
    this.#end -= samples.length;
    return out.subarray(0, written);
  }
}

/** Gathers samples into pieces of `size` and hands each full piece to `send`. */
export class Pieces {
  readonly #size: number;
  readonly #send: (piece: Float32Array) => void;
  #piece: Float32Array;
  #filled = 0;

  constructor(send: (piece: Float32Array) => void, size: number = PIECE) {
    this.#size = size;
    this.#send = send;
    this.#piece = new Float32Array(size);
  }

  push(samples: Float32Array): void {
    let from = 0;
    while (from < samples.length) {
      const take = Math.min(this.#size - this.#filled, samples.length - from);
      this.#piece.set(samples.subarray(from, from + take), this.#filled);
      this.#filled += take;
      from += take;
      if (this.#filled === this.#size) {
        this.#send(this.#piece);
        this.#piece = new Float32Array(this.#size);
        this.#filled = 0;
      }
    }
  }
}
