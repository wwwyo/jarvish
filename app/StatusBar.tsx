// What Jarvis is doing now (the line in the notch), which model it thinks with (and a way to switch) and how full
// that model's context is (the foot of the notch's card). Everything comes from the wrapper's events and its
// model list.
import { ChevronDown, Clock } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ContextUse, ModelInfo } from '../wrapper/events.ts';
import type { Step } from './conversation.ts';
import { useMessages } from './i18n/index.ts';
import type { Models } from './wrapper.ts';

export interface Activity {
  connected: boolean;
  busy: boolean;
  waiting: boolean;
  startedAt: number | null;
  tools: Step[];
  lastStep: string | null;
  steps: number;
}

/** The model that answers, with the menu to switch it, and how full its context is. */
export function StatusMeta({
  model,
  context,
  models,
  onPick,
}: {
  model: ModelInfo | null;
  context: ContextUse | null;
  models: Models | null;
  onPick: (model: string | null) => void;
}) {
  return (
    <div className="status-meta">
      <ModelPicker model={model} models={models} onPick={onPick} />
      {context ? <ContextMeter context={context} /> : null}
    </div>
  );
}

/** How many characters of the owner's words the line shows while they talk: the latest ones. */
const HEARING_CHARS = 48;

/** The end of the words heard so far, cut at the front so the latest stay in view. */
export function latestWords(text: string, max = HEARING_CHARS): string {
  const chars = Array.from(text.trim());
  return chars.length <= max ? chars.join('') : `…${chars.slice(-max).join('').trimStart()}`;
}

/**
 * What Jarvis is doing now, in a few words; `idle` is what it says while nothing is under way, and nothing when it
 * is empty. `hearing`: the owner's words so far while they talk, shown before anything else.
 */
export function ActivityLine({
  activity,
  idle,
  hearing,
}: {
  activity: Activity;
  idle?: string;
  hearing?: string | null;
}) {
  const t = useMessages();
  const seconds = useElapsed(activity.busy ? activity.startedAt : null);
  const running = activity.tools.at(-1);
  if (activity.connected && hearing) {
    return (
      <p className="activity" data-hearing="" aria-live="off">
        <span className="activity-dot" aria-hidden />
        <span className="activity-text">{latestWords(hearing)}</span>
      </p>
    );
  }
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

const DEFAULT = '';

function ModelPicker({
  model,
  models,
  onPick,
}: {
  model: ModelInfo | null;
  models: Models | null;
  onPick: (model: string | null) => void;
}) {
  const t = useMessages();
  const current = model?.name ?? null;
  if (!models || models.choices.length === 0) {
    return current ? <span className="model">{current}</span> : null;
  }
  const selected = models.selected ?? DEFAULT;
  const pending = pickPending({ pending: models.pending, selected: models.selected }, model);
  // What shows is only the model's own name, faint, with a small chevron; the select lies invisibly over it.
  const shown =
    models.selected === null
      ? !pending && current
        ? current
        : models.defaultLabel
      : (models.choices.find((choice) => choice.id === models.selected)?.label ?? models.selected);
  return (
    <label className="model model-pick" title={model ? t.modelAnswering(model.id) : undefined}>
      <span className="visually-hidden">{t.model}</span>
      <span className="model-shown" aria-hidden>
        {shown}
        <ChevronDown size={10} />
      </span>
      <select
        value={selected}
        onChange={(event) => onPick(event.currentTarget.value === DEFAULT ? null : event.currentTarget.value)}
      >
        {/*
          The default's own name, and once it has taken effect, the model that really answers after it. While
          the switch is still pending, the answering model is the one from before, so it is left out.
        */}
        <option value={DEFAULT}>
          {models.selected === null && !pending && current ? `${models.defaultLabel}: ${current}` : models.defaultLabel}
        </option>
        {models.choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
          </option>
        ))}
      </select>
      {pending ? (
        <span className="model-pending" role="img" aria-label={t.fromNextMessage} title={t.fromNextMessage}>
          <Clock size={10} aria-hidden />
        </span>
      ) : null}
    </label>
  );
}

/**
 * Whether a pick is still waiting to answer, so the menu says `次の発言から` and the default does not name the
 * model that answers: a pick has taken effect only with the next message, and until then the model answering is
 * the one from before. The page keeps nothing of its own here — the harness is the only one that knows whether
 * the pick has started (`pending`, from `GET /conversations/:id/models`), which a reloaded page would otherwise
 * have to guess. Picking the model that answers changes nothing.
 */
export function pickPending(
  { pending, selected }: { pending: boolean; selected: string | null },
  answering: ModelInfo | null,
): boolean {
  return pending && answering !== null && !(selected !== null && sameModel(answering.id, selected));
}

/**
 * True when the model that answers is the one picked. Exact, except a context-window suffix Claude Code may add
 * (`claude-opus-5-5[1m]`), so `openai/gpt-4o` is not taken for `openai/gpt-4o-mini`.
 */
export function sameModel(answering: string, picked: string): boolean {
  return answering === picked || answering.startsWith(`${picked}[`);
}

/** How full the context is, as a ring that fills; the numbers are in its tooltip. */
function ContextMeter({ context }: { context: ContextUse }) {
  const t = useMessages();
  const percent = Math.min(100, Math.max(0, Math.round(context.percent)));
  const level = percent >= 85 ? 'high' : percent >= 60 ? 'mid' : 'low';
  const label = `${t.contextUsed}: ${t.contextFill(percent, tokens(context.used), tokens(context.size))}`;
  return (
    <span className="context" data-level={level} role="img" aria-label={label} title={label}>
      <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden>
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
