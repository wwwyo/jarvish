// How fast Jarvis reads aloud, as a share of the voice's own pace. Picked in the settings window's voice tab, as a
// video player's playback speed is, and kept in the app's own storage, which the panel and the settings window
// share: the panel reads it again for each sentence it reads aloud, so a new pick counts from the next sentence.

/** The speeds the owner can pick, slowest first. */
export const SPEEDS = [0.75, 1, 1.2, 1.5, 1.75, 2] as const;
export type Speed = (typeof SPEEDS)[number];

const SPEED_KEY = 'jarvis-speech-speed';

/** The speed on offer nearest to `value` (an older 1.25 becomes 1.2); 1 when it is not a number. */
export function nearestSpeed(value: number): Speed {
  if (!Number.isFinite(value) || value <= 0) return 1;
  let best: Speed = 1;
  for (const speed of SPEEDS) if (Math.abs(speed - value) < Math.abs(best - value)) best = speed;
  return best;
}

/** The speed the owner picked last; 1 when none is kept or the storage cannot be read. */
export function readSpeed(): Speed {
  try {
    const kept = localStorage.getItem(SPEED_KEY);
    return kept === null ? 1 : nearestSpeed(Number(kept));
  } catch {
    return 1;
  }
}

/** Keeps the owner's pick where the panel reads it; false when the storage cannot be written. */
export function keepSpeed(speed: Speed): boolean {
  try {
    localStorage.setItem(SPEED_KEY, String(speed));
    return true;
  } catch {
    return false;
  }
}

/** The speed as the owner reads it: 1.2×. */
export function speedLabel(speed: number): string {
  return `${speed}×`;
}
