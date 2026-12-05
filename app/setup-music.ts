const CHORDS = [
  [130.81, 196.0, 246.94, 293.66, 329.63],
  [110.0, 164.81, 196.0, 246.94, 261.63],
  [87.31, 130.81, 164.81, 196.0, 220.0],
  [98.0, 146.83, 196.0, 220.0, 293.66],
];
const CHORD_TIME = 8;
const SWELL = 3;
const FIRST_SWELL = 0.6;
const FULL = 0.16;
const LOW = 0.035;

export interface SetupMusic {
  start(): void;
  mute(muted: boolean): void;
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
