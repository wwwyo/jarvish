export type LevelSource = 'owner' | 'jarvis' | 'both';

export const ORB_FOLLOWS: LevelSource = 'both';

const VOICE_QUIET_DB = -48;
const VOICE_LOUD_DB = -14;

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

const QUIET_DB = -55;
const LOUD_DB = -18;

export function pieceLoudness(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  const rms = Math.sqrt(sum / samples.length);
  if (!Number.isFinite(rms) || rms <= 0) return 0;
  const decibels = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (decibels - QUIET_DB) / (LOUD_DB - QUIET_DB)));
}

export function pick(levels: { owner: number; jarvis: number }, follows: LevelSource): number {
  if (follows === 'owner') return levels.owner;
  if (follows === 'jarvis') return levels.jarvis;
  return Math.max(levels.owner, levels.jarvis);
}

export function smooth(previous: number, next: number): number {
  return next > previous ? next : previous * 0.85 + next * 0.15;
}

const JARVIS_FLOOR = 0.2;
const ROOM = 0.65;
const SPEAKING = 0.27;
const OWNER_CURVE = 0.6;

function above(level: number, floor: number): number {
  if (!Number.isFinite(level) || level <= floor) return 0;
  return Math.min(1, (level - floor) / (1 - floor));
}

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

const OWNER_GAIN = 2;

export function ownerBar(level: number, index: number, time: number): number {
  if (!Number.isFinite(level) || level <= 0) return 0;
  const fast = Math.sin(time / (55 + index * 13) + index * 2.1);
  const slow = Math.sin(time / (170 + index * 41) + index * 0.7);
  const shake = 0.75 + 0.2 * fast + 0.15 * slow;
  return Math.min(1, Math.max(0, level * OWNER_GAIN * shake));
}

const JARVIS_GAIN = 1.6;

export function jarvisBar(level: number, index: number, time: number): number {
  if (!Number.isFinite(level) || level <= 0) return 0;
  const wave = Math.sin(time / 110 - index * 0.9);
  const beat = Math.sin(time / (75 + index * 11) + index * 1.7);
  const shape = 0.72 + 0.22 * wave + 0.1 * beat;
  return Math.min(1, Math.max(0, level * JARVIS_GAIN * shape));
}
