// The few words the notch says when something is not as it should be (still connecting, the voice not listening)
// and how full the conversation's context is (a ring at the notch's top right). What Jarvis is doing shows in the
// notch's signal alone, with no words and no clock.
import type { ContextUse } from '../wrapper/events.ts';
import { useMessages } from './i18n/index.ts';

/** Still connecting, or what the voice says when it is not listening (`voice`); nothing when all is well. */
export function ActivityLine({ connected, voice }: { connected: boolean; voice: string }) {
  const t = useMessages();
  const text = connected ? voice : t.connecting;
  if (!text) return null;
  return (
    <p className="activity" role="status">
      <span key={text} className="activity-text">
        {text}
      </span>
    </p>
  );
}

/** How full the context is: a ring that fills, with the share and the tokens only in its label. */
export function ContextMeter({ context }: { context: ContextUse }) {
  const t = useMessages();
  const percent = Math.min(100, Math.max(0, Math.round(context.percent)));
  const level = percent >= 85 ? 'high' : percent >= 60 ? 'mid' : 'low';
  const label = `${t.contextUsed}: ${t.contextFill(percent, tokens(context.used), tokens(context.size))}`;
  return (
    <span className="context" data-level={level} role="img" aria-label={label} title={label}>
      <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden>
        <circle className="context-track" cx="10" cy="10" r="8" />
        <circle className="context-fill" cx="10" cy="10" r="8" pathLength={100} strokeDasharray={`${percent} 100`} />
      </svg>
    </span>
  );
}

/** 84,000 as 84k, 1,000,000 as 1M. */
export function tokens(count: number): string {
  if (count >= 1_000_000) return `${trim(count / 1_000_000)}M`;
  if (count >= 1_000) return `${trim(count / 1_000)}k`;
  return String(count);
}

function trim(value: number): string {
  return value >= 100 ? String(Math.round(value)) : String(Math.round(value * 10) / 10);
}
