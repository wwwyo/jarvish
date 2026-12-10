import { Channel, invoke } from '@tauri-apps/api/core';

import { EVENTS } from '../src/desktop.ts';
import type { Language } from '../src/language.ts';
import workletUrl from './mic-worklet.ts?worker&url';
import { Pieces, Resampler } from './voice-audio.ts';
import { audible, pieceLoudness, smooth } from './voice-level.ts';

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
  | { type: 'ready' | 'started' | 'stopped' | 'backchannel' }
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
  setLanguage(language: Language): void;
  setHint(hint: string): void;
  close(closed: boolean): void;
  stop(): void;
}

export interface VoiceOptions {
  language: Language;
  hint: string;
  modelName: string;
  onHeard: (heard: Heard) => void;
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
  let ended = false;
  let ready = false;
  let ownerSpeaking = false;
  let session: number | null = null;
  let unwait: ((error: Error) => void) | null = null;

  const end = () => {
    if (ended) return false;
    ended = true;
    for (const track of microphone.getTracks()) track.stop();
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
    session = await invoke<number>('voice_listen', {
      language: options.language,
      vocabulary: options.hint,
      onHeard: heard,
    });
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

    let shown = 0;
    return {
      echoCancelled: microphone.getAudioTracks().every((track) => track.getSettings().echoCancellation === true),
      modelName: options.modelName,
      level: () => {
        shown = smooth(shown, audible(owner(), ownerSpeaking));
        return shown;
      },
      setLanguage: (next) => {
        void invoke('voice_language', { language: next }).catch(() => undefined);
      },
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
