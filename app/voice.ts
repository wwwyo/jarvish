// The voice in the panel. The panel's own microphone, with the web view's echo cancelling, is heard by the app's
// native side (src-tauri/src/listen.rs: voice activity, end of turn, barge-in by words, transcription), and
// Jarvis's answer is read by the engine and voice picked in the settings window (src-tauri/src/speak.rs) and
// played here, in the same web view, so its own voice is taken out of what the microphone hears. What is said
// and answered goes through the wrapper's conversation like typed words (voice-talk.ts).
import { Channel, invoke } from '@tauri-apps/api/core';

import type { Language } from '../src/language.ts';
import workletUrl from './mic-worklet.ts?worker&url';
import type { Pace } from './notch-line.ts';
import { Pieces, Resampler } from './voice-audio.ts';
import { audible, type LevelSource, loudness, pieceLoudness, smooth } from './voice-level.ts';
import { firstPieces } from './voice-words.ts';

/** What the settings window sends when the owner picks another model, engine or voice (src-tauri/src/voice.rs). */
export const VOICE_CHANGED = 'voice-changed';

/** One thing the voice needs, and how far its download has come. */
export interface Part {
  ready: boolean;
  downloaded: number | null;
  downloadMb: number;
  error: string | null;
}

export interface Readiness {
  /** False where the voice cannot listen at all on this computer. */
  supported: boolean;
  kit: Part;
  model: Part;
  modelName: string;
}

/** What the listener says (listen.rs, Heard). */
export type Heard =
  | { type: 'ready' | 'started' | 'stopped' | 'interrupt' | 'backchannel' }
  /**
   * The words of a finished turn. `complete`: Smart Turn was sure the owner had finished; false when silence alone
   * ended it, so they may only have been pausing.
   */
  | { type: 'turn'; text: string; complete: boolean }
  /**
   * The words of the turn under way so far while the owner talks, phrase by phrase or as an engine such as
   * SpeechAnalyzer hears them. Empty: stop showing them.
   */
  | { type: 'words'; text: string }
  | { type: 'missed' | 'failed'; message: string };

/**
 * How far the kit and the model chosen for `language` have come, and starts downloading what is missing (`retry`:
 * after a failure).
 */
export function prepareVoice(retry: boolean, language: Language): Promise<Readiness> {
  return invoke<Readiness>('voice_prepare', { retry, language });
}

/** The share of what is downloading that has arrived, from 0 to 1, or null when nothing is. */
export function downloaded(readiness: Readiness): number | null {
  const parts = [readiness.kit, readiness.model].filter((part) => !part.ready);
  const total = parts.reduce((sum, part) => sum + part.downloadMb * 1_000_000, 0);
  if (total === 0 || parts.every((part) => part.downloaded === null)) return null;
  const got = parts.reduce((sum, part) => sum + (part.downloaded ?? 0), 0);
  return Math.min(1, got / total);
}

export interface VoiceLink {
  /** True when the web view says it cancels echo on the microphone. */
  echoCancelled: boolean;
  /** The transcription model it listens with. */
  modelName: string;
  /** The level the notch's bars show now, from 0 to 1: 0 unless someone speaks (voice-level.ts, audible). */
  level(): number;
  /**
   * Reads one sentence aloud, after those already waiting. `started`, when given, is called as its first sound
   * plays, with how long it took to read it into sound. `shown` is the sentence as written, which the panel is
   * told it is saying (the words read may spell a word by its reading instead).
   */
  speak(text: string, started?: (readingMs: number) => void, shown?: string): void;
  /** Stops Jarvis's voice now and drops what was waiting. */
  hush(): void;
  /** Listens and speaks in another language from now on. */
  setLanguage(language: Language): void;
  /** Opens the engine and loads the voice picked in the settings window now, so the next sentence does not wait. */
  warm(): void;
  /** The words the recognizer should hear right (voice-words.ts, recognitionHint). */
  setHint(hint: string): void;
  /** Stops listening and lets go of the microphone. */
  stop(): void;
}

export interface VoiceOptions {
  language: Language;
  hint: string;
  /** How fast Jarvis reads aloud now, read for each sentence (speech-speed.ts). */
  speed?: () => number;
  modelName: string;
  follows: LevelSource;
  onHeard: (heard: Heard) => void;
  /** Jarvis's voice started or stopped reading aloud. */
  onSpeaking?: (speaking: boolean) => void;
  /**
   * The sentence Jarvis's voice is reading now, as written, as each piece's sound starts, with which part of it the
   * piece reads and how long it plays; null once it has stopped.
   */
  onSaying?: (text: string | null, pace?: Pace) => void;
  /** The microphone or the listener stopped by itself (not by `stop`). */
  onEnd: () => void;
  /** Gives up while it starts: the microphone and the listener are let go of. */
  signal?: AbortSignal;
}

/** How long the audio may take to start before the voice gives up and lets the microphone go. */
const RESUME_WAIT_MS = 5_000;

/** Takes the microphone, starts the listener and waits until it hears. */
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
  /** Whether the listener hears the owner speaking now, from its own start and stop. */
  let ownerSpeaking = false;
  /** The listener this voice started, so stopping it never stops a newer one. */
  let session: number | null = null;
  /** Ends the wait for the listener when the voice ends first. */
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
  // Permission taken back or the microphone unplugged.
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
    // Ending first rejects it while nothing waits on it yet.
    loaded.catch(() => undefined);
    session = await invoke<number>('voice_listen', { language, vocabulary: options.hint, onHeard: heard });
    // Stopped while the listener was asked for: it is let go of at once.
    if (ended) void invoke('voice_unlisten', { session }).catch(() => undefined);
    await loaded;
    if (ended) throw new Error('the microphone ended before the voice was ready');

    const input = context.createMediaStreamSource(microphone);
    const node = new AudioWorkletNode(context, 'jarvis-microphone', { numberOfInputs: 1, numberOfOutputs: 1 });
    const down = new Resampler(context.sampleRate);
    let inFlight = 0;
    const pieces = new Pieces((piece) => {
      // A listener that falls behind loses audio rather than piling it up.
      if (ended || inFlight > 10) return;
      inFlight += 1;
      invoke('voice_hear', new Uint8Array(piece.buffer, piece.byteOffset, piece.byteLength))
        .catch(() => undefined)
        .finally(() => {
          inFlight -= 1;
        });
    });
    // How loud the owner is, read from the same samples the listener gets, so the bars follow what is heard.
    // The loudest piece since the bars last looked counts; a piece comes about every 40 ms and the bars look
    // every frame, so between pieces the last one holds rather than dropping to silence.
    let heardLevel = 0;
    let freshLevel: number | null = null;
    node.port.onmessage = (event: MessageEvent<Float32Array>) => {
      freshLevel = Math.max(freshLevel ?? 0, pieceLoudness(event.data));
      pieces.push(down.push(event.data));
    };
    const owner = () => {
      if (freshLevel !== null) {
        heardLevel = freshLevel;
        freshLevel = null;
      }
      return heardLevel;
    };
    // The node only runs while it is connected: through a silent gain, so the microphone is not played back.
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
      setLanguage: (next) => {
        language = next;
        void invoke('voice_language', { language: next }).catch(() => undefined);
        warm();
      },
      warm,
      setHint: (hint) => {
        void invoke('voice_vocabulary', { vocabulary: hint }).catch(() => undefined);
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

/** A sentence waiting to be read, with what to tell as its first sound plays. */
interface Line {
  text: string;
  /** The sentence as written, for the panel. */
  shown: string;
  /** Which part of the sentence this piece reads, as fractions of its length. */
  from: number;
  to: number;
  started: ((readingMs: number) => void) | undefined;
}

/** A sentence read into sound: how long that took, and what to tell as it plays. */
interface Read {
  text: string;
  shown: string;
  from: number;
  to: number;
  audio: AudioBuffer;
  started: ((readingMs: number) => void) | undefined;
  reading: number;
}

/**
 * Jarvis's voice: one sentence at a time, the next one read while this one plays. The listener is told while
 * Jarvis speaks, so speech over it is judged as cutting in or not.
 */
class Speaker {
  readonly #context: AudioContext;
  readonly #language: () => Language;
  readonly #speed: () => number;
  readonly #analyser: AnalyserNode;
  readonly #samples: Uint8Array<ArrayBuffer>;
  readonly #onSpeaking: ((speaking: boolean) => void) | undefined;
  readonly #onSaying: ((text: string | null, pace?: Pace) => void) | undefined;
  /** What the panel was last told, so it hears only of a change. */
  #told = false;
  #waiting: Line[] = [];
  /** Bumped by hush, which ends whatever was under way. */
  #round = 0;
  #running = false;
  #playing: AudioBufferSourceNode | null = null;
  #ended: (() => void) | null = null;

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
    // Nothing is playing: the first words are read on their own, so Jarvis starts speaking sooner. The first piece
    // is the one whose sound is timed. Each piece shows as the whole sentence, with the part of it that it reads.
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
    try {
      this.#playing?.stop();
    } catch {
      // Already stopped.
    }
    this.#playing = null;
    this.#ended?.();
    this.#ended = null;
    this.#tell(false);
  }

  /** Tells the listener, and the panel when it changed, whether Jarvis speaks now. */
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

  /** The next sentence waiting, made into audio, or null when none waits. */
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
    const audio = read.audio;
    return new Promise((resolve) => {
      const source = this.#context.createBufferSource();
      source.buffer = audio;
      source.connect(this.#analyser);
      this.#playing = source;
      this.#ended = resolve;
      source.addEventListener('ended', () => {
        if (this.#playing === source) this.#playing = null;
        this.#ended = null;
        resolve();
      });
      source.start();
      this.#onSaying?.(read.shown, {
        from: read.from,
        to: read.to,
        ms: audio.duration * 1000,
        at: performance.now(),
      });
      read.started?.(read.reading);
    });
  }
}

/** The audio started, or an error once it has not started in time. */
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
