// The app's short tones, made here with Web Audio so no recording is shipped. The question's window plays the chime
// as it comes in ("fon"): a soft bell, a sine and its quiet fifth above, fading out within a second. Muting and
// unmuting the microphone play two quieter, quicker notes of the same sine: falling for mute, rising for unmute.
// A reaction in place of words (conversation_react) plays one short, soft tap higher up: Jarvis took the words and
// has nothing to say back.
// The app's page may play sound without a click (Tauri's web view allows autoplay).

/** One note of a tone: its pitch in hertz, how loud against the tone's peak, and when it starts, in seconds. */
export type Note = { hz: number; level: number; at: number };

/** The bell's notes. */
export const CHIME_NOTES: readonly Note[] = [
  { hz: 880, level: 1, at: 0 },
  { hz: 1318.5, level: 0.22, at: 0 },
];
/** How loud the chime is at its peak. */
export const CHIME_PEAK = 0.12;
const CHIME_FADE = 0.7;

/** Muting: two notes stepping down a fifth. */
export const MUTE_NOTES: readonly Note[] = [
  { hz: 660, level: 1, at: 0 },
  { hz: 440, level: 1, at: 0.08 },
];
/** Unmuting: the same two notes stepping up. */
export const UNMUTE_NOTES: readonly Note[] = [
  { hz: 440, level: 1, at: 0 },
  { hz: 660, level: 1, at: 0.08 },
];
/** How loud the mute tones are at their peak: under the chime, as they follow a click the owner made. */
export const MUTE_PEAK = 0.07;
const MUTE_FADE = 0.18;

/** A reaction: one high, short tap and its quiet fifth. */
export const REACT_NOTES: readonly Note[] = [
  { hz: 1174.7, level: 1, at: 0 },
  { hz: 1760, level: 0.18, at: 0 },
];
/** How loud the reaction's tap is at its peak: as quiet as the mute tones, it only says the words were taken. */
export const REACT_PEAK = 0.07;
const REACT_FADE = 0.22;

const ATTACK = 0.012;

let context: AudioContext | null = null;

/** Plays the chime once; says nothing when the web view cannot play sound. */
export function chime(): void {
  play(CHIME_NOTES, CHIME_PEAK, CHIME_FADE);
}

/** Plays the tone for the microphone going off, or on again. */
export function muteTone(muted: boolean): void {
  play(muted ? MUTE_NOTES : UNMUTE_NOTES, MUTE_PEAK, MUTE_FADE);
}

/** Plays the tap for a reaction Jarvis gave in place of words. */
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
