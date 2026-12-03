// What Jarvis is doing now (the line in the notch) and how full the conversation's context is (the foot of the
// notch's card). Both come from the wrapper's events.
import { useEffect, useState } from 'react';

import type { ContextUse } from '../wrapper/events.ts';
import type { Step } from './conversation.ts';
import { useMessages } from './i18n/index.ts';

export interface Activity {
  connected: boolean;
  busy: boolean;
  waiting: boolean;
  startedAt: number | null;
  tools: Step[];
  lastStep: string | null;
  steps: number;
}

/** How full the conversation's context is, at the foot of the notch's card. The model is picked in the settings. */
export function StatusMeta({ context }: { context: ContextUse | null }) {
  return <div className="status-meta">{context ? <ContextMeter context={context} /> : null}</div>;
}

/** What Jarvis is doing now, in a few words; `idle` is what it says while nothing is under way, and nothing when it is empty. */
export function ActivityLine({ activity, idle }: { activity: Activity; idle?: string }) {
  const t = useMessages();
  const seconds = useElapsed(activity.busy ? activity.startedAt : null);
  const running = activity.tools.at(-1);
  const [text, working] = !activity.connected
    ? [t.connecting, true]
    : activity.waiting
      ? [t.waitingForYou, false]
      : running
        ? [`${running.label}…`, true]
        : activity.busy
          ? [t.thinking, true]
          : [idle ?? t.idle, false];
  // Nothing to say (the voice listening as it always does): no line at all.
  if (!text) return null;
  return (
    <p
      className="activity"
      data-working={working ? '' : undefined}
      role="status"
      title={running?.name ?? (activity.busy && activity.lastStep ? t.thinkingAfter(activity.lastStep) : undefined)}
    >
      <span className="activity-dot" aria-hidden />
      <span className="activity-text">{text}</span>
      {activity.busy && seconds !== null ? (
        <span className="activity-time" title={activity.steps > 0 ? t.steps(activity.steps) : undefined}>
          {t.seconds(seconds)}
        </span>
      ) : null}
    </p>
  );
}

/** Seconds since `from`, ticking once a second; null when there is nothing to time. */
function useElapsed(from: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (from === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [from]);
  return from === null ? null : Math.max(0, Math.floor((now - from) / 1_000));
}

/** How full the context is: a ring that fills, the share used and the tokens. */
function ContextMeter({ context }: { context: ContextUse }) {
  const t = useMessages();
  const percent = Math.min(100, Math.max(0, Math.round(context.percent)));
  const level = percent >= 85 ? 'high' : percent >= 60 ? 'mid' : 'low';
  const label = `${t.contextUsed}: ${t.contextFill(percent, tokens(context.used), tokens(context.size))}`;
  return (
    <span className="context" data-level={level} role="img" aria-label={label} title={label}>
      <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden>
        <circle className="context-track" cx="10" cy="10" r="8" />
        <circle className="context-fill" cx="10" cy="10" r="8" pathLength={100} strokeDasharray={`${percent} 100`} />
      </svg>
      <span aria-hidden>{t.contextShort(percent, tokens(context.used), tokens(context.size))}</span>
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
