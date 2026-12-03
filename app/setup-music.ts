// The quiet music under the first-run steps, made here with Web Audio, so no recording is shipped: a slow pad of
// soft chords, low-passed and breathing. It starts as soon as the steps show: the app's page may play sound
// without a click (Tauri's web view allows autoplay), and a click still resumes it should the web view ever hold
// it back. It can be muted from the corner, and is turned down while a step uses the microphone.

/** The chords the pad moves through, as frequencies in hertz: Cmaj9, Am9, Fmaj9, Gsus2. */
const CHORDS = [
  [130.81, 196.0, 246.94, 293.66, 329.63],
  [110.0, 164.81, 196.0, 246.94, 261.63],
  [87.31, 130.81, 164.81, 196.0, 220.0],
  [98.0, 146.83, 196.0, 220.0, 293.66],
];
/** How long each chord lasts, in seconds. */
const CHORD_TIME = 8;
/** How long a chord takes to swell, in seconds; the first one is quick, so the music is there with the screen. */
const SWELL = 3;
const FIRST_SWELL = 0.6;
/** The loudest the music gets, and how far down it goes while a step uses the microphone. */
const FULL = 0.16;
const LOW = 0.035;

export interface SetupMusic {
  /** Starts it, or resumes it if the web view held it back; called when the steps show, and again on a click. */
  start(): void;
  /** Mutes it or lets it play. */
  mute(muted: boolean): void;
  /** Turns it down while a step uses the microphone, and back up after. */
  duck(low: boolean): void;
  stop(): void;
}

export function setupMusic(): SetupMusic {
  let context: AudioContext | null = null;
  let master: GainNode | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let muted = false;
  let low = false;
  let at = 0;

  const level = () => (muted ? 0 : low ? LOW : FULL);
  const settle = (pace = 0.6) => {
    if (!context || !master) return;
    master.gain.cancelScheduledValues(context.currentTime);
    master.gain.setTargetAtTime(level(), context.currentTime, pace);
  };

  const chord = (swell = SWELL) => {
    if (!context || !master) return;
    const now = context.currentTime;
    const notes = CHORDS[at % CHORDS.length] ?? [];
    at += 1;
    for (const [index, frequency] of notes.entries()) {
      for (const detune of [-6, 6]) {
        const voice = context.createOscillator();
        voice.type = index === 0 ? 'sine' : 'triangle';
        voice.frequency.value = frequency;
        voice.detune.value = detune;
        const gain = context.createGain();
        const peak = (index === 0 ? 0.22 : 0.1) / notes.length;
        gain.gain.setValueAtTime(0, now);
        gain.gain.linearRampToValueAtTime(peak, now + swell);
        gain.gain.setValueAtTime(peak, now + CHORD_TIME - 1);
        gain.gain.linearRampToValueAtTime(0, now + CHORD_TIME + 3);
        voice.connect(gain).connect(master);
        voice.start(now);
        voice.stop(now + CHORD_TIME + 3.2);
      }
    }
    timer = setTimeout(() => chord(), CHORD_TIME * 1000);
  };

  return {
    start() {
      if (context) {
        void context.resume().catch(() => undefined);
        return;
      }
      try {
        context = new AudioContext();
      } catch {
        return;
      }
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1400;
      // A soft echo, so the pad sounds like it fills a room.
      const echo = context.createDelay(1);
      echo.delayTime.value = 0.42;
      const feedback = context.createGain();
      feedback.gain.value = 0.35;
      master = context.createGain();
      master.gain.value = 0;
      master.connect(filter);
      filter.connect(context.destination);
      filter.connect(echo);
      echo.connect(feedback).connect(echo);
      echo.connect(context.destination);
      settle(0.1);
      chord(FIRST_SWELL);
    },
    mute(next) {
      muted = next;
      settle();
    },
    duck(next) {
      low = next;
      settle();
    },
    stop() {
      clearTimeout(timer);
      void context?.close().catch(() => undefined);
      context = null;
      master = null;
    },
  };
}
