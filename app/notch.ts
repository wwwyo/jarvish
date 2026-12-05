import type { GlassPane } from './wrapper.ts';

export const NOTCH_CONTROLS = '.notch-controls';

export function opensOnClick(open: boolean, target: { closest(selector: string): unknown } | null): boolean {
  if (open) return false;
  return !target?.closest(NOTCH_CONTROLS);
}

export function glassPane(
  card: { x: number; y: number; width: number; height: number },
  bar: number,
  radius: number,
): GlassPane | null {
  const values = [card.x, card.y, card.width, card.height, bar, radius];
  if (values.some((value) => !Number.isFinite(value))) return null;
  const round = Math.max(0, radius);
  const top = Math.max(card.y, card.y + bar - round);
  const height = card.y + card.height - top;
  if (card.width <= 0 || height <= round) return null;
  return { x: card.x, y: top, width: card.width, height, radius: round };
}

const RETRY_MS = [2_000, 4_000, 8_000, 16_000, 30_000];

export function retryDelay(attempt: number): number {
  return RETRY_MS[Math.min(Math.max(0, Math.floor(attempt)), RETRY_MS.length - 1)] as number;
}

export type SignalState =
  | 'offline'
  | 'starting'
  | 'deaf'
  | 'muted'
  | 'listening'
  | 'hearing'
  | 'heard'
  | 'reacted'
  | 'thinking'
  | 'working'
  | 'answering'
  | 'waiting';

export interface SignalInputs {
  connected: boolean;
  orb: 'offline' | 'idle' | 'thinking' | 'working' | 'answering' | 'waiting';
  voice: 'preparing' | 'joining' | 'on' | 'away' | 'denied' | 'unsupported' | 'muted';
  muted: boolean;
  hearing: boolean;
  heard?: boolean;
  speaking?: boolean;
  reacted?: boolean;
}

export const HEARD_HOLD_MS = 700;

export const REACTED_HOLD_MS = 900;

export function signalOf(inputs: SignalInputs): SignalState {
  if (!inputs.connected || inputs.orb === 'offline') return 'offline';
  if (inputs.reacted && inputs.orb !== 'waiting' && !inputs.speaking && !inputs.hearing) return 'reacted';
  if (inputs.heard && inputs.orb !== 'waiting' && inputs.orb !== 'answering') return 'heard';
  if (inputs.orb === 'waiting') return 'waiting';
  if (inputs.speaking) return 'answering';
  if (inputs.orb !== 'idle') return inputs.orb;
  if (inputs.muted || inputs.voice === 'muted') return 'muted';
  if (inputs.voice === 'preparing' || inputs.voice === 'joining') return 'starting';
  if (inputs.voice !== 'on') return 'deaf';
  return inputs.hearing ? 'hearing' : 'listening';
}
