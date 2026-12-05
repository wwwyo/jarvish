// How loud the voices are, for the assistant's round shape: a number from 0 (quiet) to 1 (loud), read from
// the owner's microphone and from Jarvis's voice as it plays. Kept apart from the audio itself (voice.ts) so it
// runs in tests.

/** Whose voice moves the assistant. */
export type LevelSource = 'owner' | 'jarvis' | 'both';

/** Which voice the assistant follows: both, the owner's and Jarvis's. One line to change it. */
export const ORB_FOLLOWS: LevelSource = 'both';

/** Jarvis's voice is drawn from silence at this many decibels below full scale... */
const VOICE_QUIET_DB = -48;
/** ...to full height at this many: its sentences sit around -20 dB, so they fill most of the height. */
const VOICE_LOUD_DB = -14;

/**
 * The loudness of one frame of samples from an AnalyserNode's getByteTimeDomainData (128 is silence), from 0 to 1
 * on a decibel scale. A straight scale left Jarvis's ordinary voice at a third of the height, so the bars barely
 * moved while it spoke.
 */
export function loudness(samples: Uint8Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) {
    const centred = (sample - 128) / 128;
    sum += centred * centred;
  }
  const rms = Math.sqrt(sum / samples.length);
  if (!Number.isFinite(rms) || rms <= 0) return 0;
  const decibels = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (decibels - VOICE_QUIET_DB) / (VOICE_LOUD_DB - VOICE_QUIET_DB)));
}

/** The owner's voice is drawn from silence at this many decibels below full scale... */
const QUIET_DB = -55;
/** ...to full height at this many: a voice heard through echo cancelling and noise suppression sits far below 0. */
const LOUD_DB = -18;

/**
 * The loudness of one piece of the microphone's samples (from -1 to 1), from 0 to 1 on a decibel scale. A voice
 * after the web view's echo cancelling is quiet (often -40 to -25 dB), so a straight scale left the bars at rest
 * while the owner spoke; decibels spread an ordinary voice over most of the height.
 */
export function pieceLoudness(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  const rms = Math.sqrt(sum / samples.length);
  if (!Number.isFinite(rms) || rms <= 0) return 0;
  const decibels = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (decibels - QUIET_DB) / (LOUD_DB - QUIET_DB)));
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

/** Below this (about -41 dB) Jarvis's voice is a pause between its words: the bars stay still. */
const JARVIS_FLOOR = 0.2;
/** Below this (about -31 dB) the microphone hears only the room (a fan, typing), not a voice. */
const ROOM = 0.65;
/**
 * While the listener hears the owner speaking, a voice above about -45 dB moves the bars; the room between their
 * words (a fan, -50 dB and below) stays under it, so the bars do not jump in a pause.
 */
const SPEAKING = 0.27;
/** The owner's voice above its floor is lifted by this curve, so an ordinary voice (-40 to -30 dB) stands tall. */
const OWNER_CURVE = 0.6;

/** The level above `floor`, from 0 at it to 1 at the top; 0 at or below it. */
function above(level: number, floor: number): number {
  if (!Number.isFinite(level) || level <= floor) return 0;
  return Math.min(1, (level - floor) / (1 - floor));
}

/**
 * The level the bars show for the voices they follow: 0 unless a voice is heard, so they move only while someone
 * speaks. The owner's voice (pieceLoudness) counts above the room, or above a lower floor once the listener says
 * the owner is speaking, and is lifted by a curve so it does not sit low; Jarvis's (loudness) counts above the
 * pauses between its words.
 */
export function audible(
  levels: { owner: number; jarvis: number },
  ownerSpeaking: boolean,
  follows: LevelSource,
): number {
  return pick(
    {
      owner: above(levels.owner, ownerSpeaking ? SPEAKING : ROOM) ** OWNER_CURVE,
      jarvis: above(levels.jarvis, JARVIS_FLOOR),
    },
    follows,
  );
}

/** While the owner talks, their voice is drawn this much taller than the level, so even a soft voice fills the bars. */
const OWNER_GAIN = 2;

/**
 * How tall one bar stands, from 0 to 1, for the owner's voice at `level`: each bar jumps on its own beat, so the
 * row shakes with their voice instead of rising and falling as one block. `time` is in milliseconds.
 */
export function ownerBar(level: number, index: number, time: number): number {
  if (!Number.isFinite(level) || level <= 0) return 0;
  // Two quick waves per bar, at speeds no two bars share, give each its own uneven jump. A bar never drops below
  // 0.4 of its height while the owner speaks, so the row stays up through a word rather than sinking to rest.
  const fast = Math.sin(time / (55 + index * 13) + index * 2.1);
  const slow = Math.sin(time / (170 + index * 41) + index * 0.7);
  const shake = 0.75 + 0.2 * fast + 0.15 * slow;
  return Math.min(1, Math.max(0, level * OWNER_GAIN * shake));
}

/** While Jarvis speaks, its voice is drawn this much taller than the level, so an ordinary sentence fills the bars. */
const JARVIS_GAIN = 1.6;

/**
 * How tall one bar stands, from 0 to 1, for Jarvis's voice at `level`: a wave runs across the row with its voice,
 * so it moves as one sweep rather than the owner's separate jumps (ownerBar), and each bar keeps a small beat of
 * its own. `time` is in milliseconds.
 */
export function jarvisBar(level: number, index: number, time: number): number {
  if (!Number.isFinite(level) || level <= 0) return 0;
  // The wave travels left to right about twice a second; the beat keeps neighbours from moving in lockstep. A bar
  // never drops below about 0.4 of its height while Jarvis speaks.
  const wave = Math.sin(time / 110 - index * 0.9);
  const beat = Math.sin(time / (75 + index * 11) + index * 1.7);
  const shape = 0.72 + 0.22 * wave + 0.1 * beat;
  return Math.min(1, Math.max(0, level * JARVIS_GAIN * shape));
}
