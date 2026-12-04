// The short tone the question's window plays as it comes in ("fon"), made here with Web Audio so no recording is
// shipped: a soft bell, a sine and its quiet fifth above, quick to start and fading out within a second. The app's
// page may play sound without a click (Tauri's web view allows autoplay).

/** The bell's notes, in hertz, and how loud each is against the first. */
export const CHIME_NOTES: readonly { hz: number; level: number }[] = [
  { hz: 880, level: 1 },
  { hz: 1318.5, level: 0.22 },
];
/** How loud the chime is at its peak, how long it takes to get there and to fade out, in seconds. */
export const CHIME_PEAK = 0.12;
const ATTACK = 0.012;
const FADE = 0.7;

let context: AudioContext | null = null;

/** Plays the chime once; says nothing when the web view cannot play sound. */
export function chime(): void {
  try {
    context ??= new AudioContext();
    const audio = context;
    void audio.resume().catch(() => undefined);
    const start = audio.currentTime + 0.01;
    for (const { hz, level } of CHIME_NOTES) {
      const tone = audio.createOscillator();
      tone.type = 'sine';
      tone.frequency.value = hz;
      const envelope = audio.createGain();
      envelope.gain.setValueAtTime(0, start);
      envelope.gain.linearRampToValueAtTime(CHIME_PEAK * level, start + ATTACK);
      envelope.gain.exponentialRampToValueAtTime(0.0001, start + ATTACK + FADE);
      tone.connect(envelope).connect(audio.destination);
      tone.start(start);
      tone.stop(start + ATTACK + FADE + 0.05);
    }
  } catch {
    // No sound: the window still shows.
  }
}
