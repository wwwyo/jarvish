export const IDLE_MINUTES = [10, 30, 60, 180, 0] as const;
export type IdleMinutes = (typeof IDLE_MINUTES)[number];
export const DEFAULT_IDLE_MINUTES: IdleMinutes = 30;
