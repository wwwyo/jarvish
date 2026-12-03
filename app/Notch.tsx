// The signal at the left of the notch: five short bars whose colour says what Jarvis is doing (listening,
// answering, waiting on the owner). They move only while a voice is heard, the owner's or Jarvis's
// (voice-level.ts, audible), and lie still otherwise. While Jarvis thinks or works a step, no voice is heard: the
// bars draw together into a small ring that turns slowly, so thinking never looks like a voice.
import { type CSSProperties, useEffect, useRef } from 'react';
import type { OrbState } from './conversation.ts';
import { type Messages, useMessages } from './i18n/index.ts';

const WORDS: Record<OrbState, keyof Messages> = {
  offline: 'orbOffline',
  idle: 'orbIdle',
  thinking: 'orbThinking',
  working: 'orbWorking',
  answering: 'orbAnswering',
  waiting: 'orbWaiting',
};

const BARS = [0.45, 0.75, 1, 0.75, 0.45];

/** The states with no voice to follow, drawn as the turning ring. */
export function ringed(state: OrbState): boolean {
  return state === 'thinking' || state === 'working';
}

export function NotchSignal({
  state,
  level = null,
}: {
  state: OrbState;
  /** How loud the voice heard now is, from 0 to 1, read once a frame; null while the voice is off. */
  level?: (() => number) | null;
}) {
  const t = useMessages();
  const shape = useRef<HTMLSpanElement>(null);
  const ring = ringed(state);

  useEffect(() => {
    const element = shape.current;
    if (!element || !level || ring) return;
    let frame = requestAnimationFrame(function draw() {
      element.style.setProperty('--level', level().toFixed(3));
      frame = requestAnimationFrame(draw);
    });
    return () => {
      cancelAnimationFrame(frame);
      element.style.removeProperty('--level');
    };
  }, [level, ring]);

  return (
    <span
      ref={shape}
      className="notch-signal"
      data-state={state}
      data-ring={ring ? '' : undefined}
      role="img"
      aria-label={`Jarvis: ${t[WORDS[state]] as string}`}
    >
      {BARS.map((weight, index) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed row of bars
          key={index}
          className="notch-bar"
          style={{ '--weight': weight, '--index': index } as CSSProperties}
          aria-hidden
        />
      ))}
    </span>
  );
}
