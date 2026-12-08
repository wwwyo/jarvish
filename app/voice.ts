import { Channel, invoke } from '@tauri-apps/api/core';

import { EVENTS } from '../src/desktop.ts';
import type { Language } from '../src/language.ts';
import workletUrl from './mic-worklet.ts?worker&url';
import type { Pace } from './notch-line.ts';
import { Pieces, Resampler } from './voice-audio.ts';
import { audible, type LevelSource, loudness, pieceLoudness, smooth } from './voice-level.ts';
import { firstPieces } from './voice-words.ts';

export const VOICE_CHANGED = EVENTS.voiceChanged;

export interface Part {
  ready: boolean;
  downloaded: number | null;
  downloadMb: number;
  error: string | null;
}

export interface Readiness {
  supported: boolean;
  kit: Part;
  model: Part;
  modelName: string;
}

export type Heard =
  | { type: 'ready' | 'started' | 'stopped' | 'interrupt' | 'backchannel' }
  | { type: 'turn'; text: string; complete: boolean }
  | { type: 'words'; text: string }
  | { type: 'missed' | 'failed'; message: string };

export function prepareVoice(retry: boolean, language: Language): Promise<Readiness> {
  return invoke<Readiness>('voice_prepare', { retry, language });
}

export function downloaded(readiness: Readiness): number | null {
  const parts = [readiness.kit, readiness.model].filter((part) => !part.ready);
  const total = parts.reduce((sum, part) => sum + part.downloadMb * 1_000_000, 0);
  if (total === 0 || parts.every((part) => part.downloaded === null)) return null;
  const got = parts.reduce((sum, part) => sum + (part.downloaded ?? 0), 0);
  return Math.min(1, got / total);
}

export interface VoiceLink {
  echoCancelled: boolean;
  modelName: string;
  level(): number;
  speak(text: string, started?: (readingMs: number) => void, shown?: string): void;
  hush(): void;
  pause(): void;
  resume(): void;
  holds(): boolean;
  setLanguage(language: Language): void;
  warm(): void;
  setHint(hint: string): void;
  close(closed: boolean): void;
  stop(): void;
}

export interface VoiceOptions {
  language: Language;
  hint: string;
  speed?: () => number;
  modelName: string;
  follows: LevelSource;
  onHeard: (heard: Heard) => void;
  onSpeaking?: (speaking: boolean) => void;
  onSaying?: (text: string | null, pace?: Pace) => void;
  onEnd: () => void;
  signal?: AbortSignal;
}

const RESUME_WAIT_MS = 5_000;

export async function startVoice(options: VoiceOptions): Promise<VoiceLink> {
  const microphone = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  if (options.signal?.aborted) {
    for (const track of microphone.getTracks()) track.stop();
    throw new Error('the voice was stopped while it started');
  }
  let context: AudioContext;
  try {
    context = new AudioContext();
  } catch (error) {
    for (const track of microphone.getTracks()) track.stop();
    throw error;
  }
  let language = options.language;
  let ended = false;
  let ready = false;
  let ownerSpeaking = false;
  let session: number | null = null;
  let unwait: ((error: Error) => void) | null = null;
  const speaker = new Speaker(
    context,
    () => language,
    options.speed ?? (() => 1),
    options.onSpeaking,
    options.onSaying,
  );

  const end = () => {
    if (ended) return false;
    ended = true;
    for (const track of microphone.getTracks()) track.stop();
    speaker.hush();
    void context.close();
    if (session !== null) void invoke('voice_unlisten', { session }).catch(() => undefined);
    unwait?.(new Error('the voice ended before the listener was ready'));
    return true;
  };
  const fail = () => {
    if (end()) options.onEnd();
  };
  for (const track of microphone.getAudioTracks()) track.addEventListener('ended', fail);
  options.signal?.addEventListener('abort', end, { once: true });

  try {
    await context.audioWorklet.addModule(workletUrl);
    const heard = new Channel<Heard>();
    const loaded = new Promise<void>((resolve, reject) => {
      unwait = reject;
      if (ended) reject(new Error('the voice ended before the listener was ready'));
      heard.onmessage = (message) => {
        if (message.type === 'ready') {
          ready = true;
          resolve();
        } else if (message.type === 'failed') {
          if (!ready) reject(new Error(message.message));
          else {
            console.warn('[jarvis] voice: the listener stopped:', message.message);
            fail();
          }
        } else if (ready && !ended) {
          if (message.type === 'started') ownerSpeaking = true;
          else if (message.type === 'stopped' || message.type === 'turn') ownerSpeaking = false;
          options.onHeard(message);
        }
      };
    });
    loaded.catch(() => undefined);
    session = await invoke<number>('voice_listen', { language, vocabulary: options.hint, onHeard: heard });
    if (ended) void invoke('voice_unlisten', { session }).catch(() => undefined);
    await loaded;
    if (ended) throw new Error('the microphone ended before the voice was ready');

    const input = context.createMediaStreamSource(microphone);
    const node = new AudioWorkletNode(context, 'jarvis-microphone', { numberOfInputs: 1, numberOfOutputs: 1 });
    const down = new Resampler(context.sampleRate);
    let inFlight = 0;
    const pieces = new Pieces((piece) => {
      if (ended || inFlight > 10) return;
      inFlight += 1;
      invoke('voice_hear', new Uint8Array(piece.buffer, piece.byteOffset, piece.byteLength))
        .catch(() => undefined)
        .finally(() => {
          inFlight -= 1;
        });
    });
    let heardLevel = 0;
    let freshLevel: number | null = null;
    let closed = false;
    node.port.onmessage = (event: MessageEvent<Float32Array>) => {
      const heard = closed ? new Float32Array(event.data.length) : event.data;
      freshLevel = Math.max(freshLevel ?? 0, pieceLoudness(heard));
      pieces.push(down.push(heard));
    };
    const owner = () => {
      if (freshLevel !== null) {
        heardLevel = freshLevel;
        freshLevel = null;
      }
      return heardLevel;
    };
    const silent = context.createGain();
    silent.gain.value = 0;
    input.connect(node).connect(silent).connect(context.destination);
    if (context.state === 'suspended') await resumed(context);
    if (ended) throw new Error('the voice was stopped while it started');

    const warm = () => void invoke('voice_speak_ready', { language }).catch(() => undefined);
    warm();
    let shown = 0;
    return {
      echoCancelled: microphone.getAudioTracks().every((track) => track.getSettings().echoCancellation === true),
      modelName: options.modelName,
      level: () => {
        shown = smooth(shown, audible({ owner: owner(), jarvis: speaker.level() }, ownerSpeaking, options.follows));
        return shown;
      },
      speak: (text, started, shown) => speaker.speak(text, started, shown),
      hush: () => speaker.hush(),
      pause: () => speaker.pause(),
      resume: () => speaker.resume(),
      holds: () => speaker.holds(),
      setLanguage: (next) => {
        language = next;
        void invoke('voice_language', { language: next }).catch(() => undefined);
        warm();
      },
      warm,
      setHint: (hint) => {
        void invoke('voice_vocabulary', { vocabulary: hint }).catch(() => undefined);
      },
      close: (shut) => {
        closed = shut;
      },
      stop: () => {
        end();
      },
    };
  } catch (error) {
    end();
    throw error;
  }
}

interface Line {
  text: string;
  shown: string;
  from: number;
  to: number;
  started: ((readingMs: number) => void) | undefined;
}

interface Read {
  text: string;
  shown: string;
  from: number;
  to: number;
  audio: AudioBuffer;
  started: ((readingMs: number) => void) | undefined;
  reading: number;
}

interface Playing {
  read: Read;
  offset: number;
  resolve: () => void;
}

class Speaker {
  readonly #context: AudioContext;
  readonly #language: () => Language;
  readonly #speed: () => number;
  readonly #analyser: AnalyserNode;
  readonly #samples: Uint8Array<ArrayBuffer>;
  readonly #onSpeaking: ((speaking: boolean) => void) | undefined;
  readonly #onSaying: ((text: string | null, pace?: Pace) => void) | undefined;
  #told = false;
  #waiting: Line[] = [];
  #round = 0;
  #running = false;
  #playing: AudioBufferSourceNode | null = null;
  #current: Playing | null = null;
  #startedAt = 0;
  #held = false;

  constructor(
    context: AudioContext,
    language: () => Language,
    speed: () => number,
    onSpeaking?: (speaking: boolean) => void,
    onSaying?: (text: string | null, pace?: Pace) => void,
  ) {
    this.#context = context;
    this.#language = language;
    this.#speed = speed;
    this.#onSpeaking = onSpeaking;
    this.#onSaying = onSaying;
    this.#analyser = context.createAnalyser();
    this.#analyser.fftSize = 512;
    this.#analyser.connect(context.destination);
    this.#samples = new Uint8Array(this.#analyser.fftSize);
  }

  level(): number {
    if (!this.#playing) return 0;
    this.#analyser.getByteTimeDomainData(this.#samples);
    return loudness(this.#samples);
  }

  speak(text: string, started?: (readingMs: number) => void, shown: string = text): void {
    if (this.#running) {
      this.#waiting.push({ text, shown, from: 0, to: 1, started });
      return;
    }
    const pieces = firstPieces(text);
    const total = pieces.reduce((sum, piece) => sum + piece.length, 0) || 1;
    let done = 0;
    this.#waiting.push(
      ...pieces.map((piece, index) => {
        const from = done / total;
        done += piece.length;
        return { text: piece, shown, from, to: done / total, started: index === 0 ? started : undefined };
      }),
    );
    void this.#run();
  }

  hush(): void {
    this.#round += 1;
    this.#waiting = [];
    this.#running = false;
    this.#stop();
    const current = this.#current;
    this.#current = null;
    current?.resolve();
    this.#tell(false);
  }

  pause(): void {
    if (this.#held) return;
    this.#held = true;
    const current = this.#current;
    if (!current || !this.#playing) return;
    const duration = current.read.audio.duration;
    current.offset = Math.min(duration, current.offset + this.#context.currentTime - this.#startedAt);
    this.#stop();
    const at = this.#at(current);
    this.#onSaying?.(current.read.shown, { from: at, to: at, ms: 0, at: performance.now() });
  }

  resume(): void {
    if (!this.#held) return;
    this.#held = false;
    if (this.#current && !this.#playing) this.#start(this.#current);
  }

  holds(): boolean {
    return this.#held && (this.#current !== null || this.#waiting.length > 0);
  }

  #stop(): void {
    const playing = this.#playing;
    this.#playing = null;
    try {
      playing?.stop();
    } catch {}
  }

  #at(current: Playing): number {
    const { read, offset } = current;
    const duration = read.audio.duration;
    const done = duration > 0 ? Math.min(1, offset / duration) : 1;
    return read.from + (read.to - read.from) * done;
  }

  #tell(speaking: boolean): void {
    void invoke('voice_speaking', { speaking }).catch(() => undefined);
    if (!speaking) this.#onSaying?.(null);
    if (this.#told === speaking) return;
    this.#told = speaking;
    this.#onSpeaking?.(speaking);
  }

  async #run(): Promise<void> {
    const round = this.#round;
    this.#running = true;
    this.#tell(true);
    let next = this.#read();
    while (next && round === this.#round) {
      const audio = await next;
      if (round !== this.#round) return;
      next = this.#read();
      if (audio) await this.#play(audio);
      if (round !== this.#round) return;
      next ??= this.#read();
    }
    if (round !== this.#round) return;
    this.#running = false;
    this.#tell(false);
  }

  #read(): Promise<Read | null> | null {
    const line = this.#waiting.shift();
    if (line === undefined) return null;
    const asked = performance.now();
    return invoke<ArrayBuffer>('voice_speak', { text: line.text, language: this.#language(), speed: this.#speed() })
      .then((wav) => this.#context.decodeAudioData(wav))
      .then((audio) => ({
        text: line.text,
        shown: line.shown,
        from: line.from,
        to: line.to,
        audio,
        started: line.started,
        reading: performance.now() - asked,
      }))
      .catch((error) => {
        console.warn('[jarvis] voice: could not read a sentence aloud:', error);
        return null;
      });
  }

  #play(read: Read): Promise<void> {
    return new Promise((resolve) => {
      const current: Playing = { read, offset: 0, resolve };
      this.#current = current;
      if (!this.#held) this.#start(current);
    });
  }

  #start(current: Playing): void {
    const { read, offset } = current;
    const source = this.#context.createBufferSource();
    source.buffer = read.audio;
    source.connect(this.#analyser);
    this.#playing = source;
    this.#startedAt = this.#context.currentTime;
    source.addEventListener('ended', () => {
      if (this.#playing !== source) return;
      this.#playing = null;
      if (this.#current === current) this.#current = null;
      current.resolve();
    });
    source.start(0, offset);
    this.#onSaying?.(read.shown, {
      from: this.#at(current),
      to: read.to,
      ms: Math.max(0, read.audio.duration - offset) * 1000,
      at: performance.now(),
    });
    if (offset === 0) read.started?.(read.reading);
  }
}

async function resumed(context: AudioContext): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      context.resume(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('the audio did not start')), RESUME_WAIT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
