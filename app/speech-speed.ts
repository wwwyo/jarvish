export const SPEEDS = [0.75, 1, 1.2, 1.5, 1.75, 2] as const;
export type Speed = (typeof SPEEDS)[number];

const SPEED_KEY = 'jarvis-speech-speed';

export function nearestSpeed(value: number): Speed {
  if (!Number.isFinite(value) || value <= 0) return 1;
  let best: Speed = 1;
  for (const speed of SPEEDS) if (Math.abs(speed - value) < Math.abs(best - value)) best = speed;
  return best;
}

export function readSpeed(): Speed {
  try {
    const kept = localStorage.getItem(SPEED_KEY);
    return kept === null ? 1 : nearestSpeed(Number(kept));
  } catch {
    return 1;
  }
}

export function keepSpeed(speed: Speed): boolean {
  try {
    localStorage.setItem(SPEED_KEY, String(speed));
    return true;
  } catch {
    return false;
  }
}

export function speedLabel(speed: number): string {
  return `${speed}×`;
}
