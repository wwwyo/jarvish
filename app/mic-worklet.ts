// The microphone's samples, taken off the audio thread (voice.ts adds this module to its AudioContext) and sent to
// the page in pieces of 2048, so the page is woken about 20 times a second rather than for every 128 samples.
export {};

declare abstract class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessor): void;

const SIZE = 2048;

class Microphone extends AudioWorkletProcessor {
  #piece = new Float32Array(SIZE);
  #filled = 0;

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (!channel) return true;
    let from = 0;
    while (from < channel.length) {
      const take = Math.min(SIZE - this.#filled, channel.length - from);
      this.#piece.set(channel.subarray(from, from + take), this.#filled);
      this.#filled += take;
      from += take;
      if (this.#filled === SIZE) {
        // The piece is handed over, not copied.
        this.port.postMessage(this.#piece, [this.#piece.buffer]);
        this.#piece = new Float32Array(SIZE);
        this.#filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('jarvis-microphone', Microphone);
