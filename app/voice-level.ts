// How loud the voices are, for the assistant's round shape: a number from 0 (quiet) to 1 (loud), read from
// the owner's microphone and from Jarvis's voice as it plays. Kept apart from the audio itself (voice.ts) so it
// runs in tests.

/** Whose voice moves the assistant. */
export type LevelSource = 'owner' | 'jarvis' | 'both';

/** Which voice the assistant follows: both, the owner's and Jarvis's. One line to change it. */
export const ORB_FOLLOWS: LevelSource = 'both';

/** Speech sits far below full scale, so the root mean square is raised before it is clipped to 1. */
const GAIN = 4;

/** The loudness of one frame of samples from an AnalyserNode's getByteTimeDomainData (128 is silence). */
export function loudness(samples: Uint8Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) {
    const centred = (sample - 128) / 128;
    sum += centred * centred;
  }
  return Math.min(1, Math.sqrt(sum / samples.length) * GAIN);
}

/** The loudness of one piece of the microphone's samples (from -1 to 1), on the same scale as loudness. */
export function pieceLoudness(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  const level = Math.sqrt(sum / samples.length) * GAIN;
  return Number.isFinite(level) ? Math.min(1, level) : 0;
}

/** The level the assistant shows for the voices it follows. */
export function pick(levels: { owner: number; jarvis: number }, follows: LevelSource): number {
  if (follows === 'owner') return levels.owner;
  if (follows === 'jarvis') return levels.jarvis;
  return Math.max(levels.owner, levels.jarvis);
}

/** Rises at once with a louder sound and falls back slowly, so the shape does not flicker between words. */
export function smooth(previous: number, next: number): number {
  return next > previous ? next : previous * 0.85 + next * 0.15;
}

/** Below this the microphone hears only the room (a fan, typing), not a voice: the bars stay still. */
const ROOM = 0.16;
/** While the listener hears the owner speaking, a softer voice is enough to move the bars. */
const SPEAKING = 0.04;

/**
 * The level the bars show: 0 unless a voice is heard, so they move only while someone speaks (the owner, by the
 * listener's word, or Jarvis's voice playing, which is far louder than the room), then rising from 0 above it.
 */
export function audible(level: number, ownerSpeaking: boolean): number {
  const floor = ownerSpeaking ? SPEAKING : ROOM;
  if (!Number.isFinite(level) || level <= floor) return 0;
  return Math.min(1, (level - floor) / (1 - floor));
}
