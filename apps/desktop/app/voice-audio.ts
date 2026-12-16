export const LISTEN_RATE = 16_000;

export const PIECE = LISTEN_RATE / 10;

export class Resampler {
  readonly #step: number;
  #end: number;
  #sum = 0;
  #count = 0;
  #at = 0;
  #last = 0;

  constructor(rate: number) {
    this.#step = rate / LISTEN_RATE;
    this.#end = this.#step;
  }

  push(samples: Float32Array): Float32Array {
    if (this.#step === 1) return samples;
    return this.#step > 1 ? this.#down(samples) : this.#up(samples);
  }

  #down(samples: Float32Array): Float32Array {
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

  #up(samples: Float32Array): Float32Array {
    if (samples.length === 0) return samples;
    const last = samples.length - 1;
    const out = new Float32Array(Math.ceil((samples.length + 1) / this.#step) + 1);
    let written = 0;
    while (this.#at <= last) {
      const i = Math.floor(this.#at);
      const from = i < 0 ? this.#last : (samples[i] ?? 0);
      const to = samples[i + 1] ?? from;
      out[written] = from + (to - from) * (this.#at - i);
      written += 1;
      this.#at += this.#step;
    }
    this.#at -= samples.length;
    this.#last = samples[last] ?? 0;
    return out.subarray(0, written);
  }
}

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
