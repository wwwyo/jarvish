export type Note = { hz: number; level: number; at: number };

export const CHIME_NOTES: readonly Note[] = [
  { hz: 880, level: 1, at: 0 },
  { hz: 1318.5, level: 0.22, at: 0 },
];
export const CHIME_PEAK = 0.12;
const CHIME_FADE = 0.7;

export const MUTE_NOTES: readonly Note[] = [
  { hz: 660, level: 1, at: 0 },
  { hz: 440, level: 1, at: 0.08 },
];
export const UNMUTE_NOTES: readonly Note[] = [
  { hz: 440, level: 1, at: 0 },
  { hz: 660, level: 1, at: 0.08 },
];
export const MUTE_PEAK = 0.07;
const MUTE_FADE = 0.18;

export const REACT_NOTES: readonly Note[] = [
  { hz: 1174.7, level: 1, at: 0 },
  { hz: 1760, level: 0.18, at: 0 },
];
export const REACT_PEAK = 0.07;
const REACT_FADE = 0.22;

const ATTACK = 0.012;

let context: AudioContext | null = null;

export function chime(): void {
  play(CHIME_NOTES, CHIME_PEAK, CHIME_FADE);
}

export function muteTone(muted: boolean): void {
  play(muted ? MUTE_NOTES : UNMUTE_NOTES, MUTE_PEAK, MUTE_FADE);
}

export function reactTone(): void {
  play(REACT_NOTES, REACT_PEAK, REACT_FADE);
}

function play(notes: readonly Note[], peak: number, fade: number): void {
  try {
    context ??= new AudioContext();
    const audio = context;
    void audio.resume().catch(() => undefined);
    const start = audio.currentTime + 0.01;
    for (const { hz, level, at } of notes) {
      const begin = start + at;
      const tone = audio.createOscillator();
      tone.type = 'sine';
      tone.frequency.value = hz;
      const envelope = audio.createGain();
      envelope.gain.setValueAtTime(0, begin);
      envelope.gain.linearRampToValueAtTime(peak * level, begin + ATTACK);
      envelope.gain.exponentialRampToValueAtTime(0.0001, begin + ATTACK + fade);
      tone.connect(envelope).connect(audio.destination);
      tone.start(begin);
      tone.stop(begin + ATTACK + fade + 0.05);
    }
  } catch {
    // No sound: what the tone marks still happens.
  }
}
