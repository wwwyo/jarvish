// The signal at the left of the notch: five short bars, and the only way the panel says what is going on. It has no
// words for a state: each one moves the bars its own way (SignalState in notch.ts, the keyframes in styles.css).
// While a voice is heard, the owner's or Jarvis's (voice-level.ts, audible), the bars follow it: the owner's
// shakes each bar on its own (ownerBar), Jarvis's moves them as one. Once the owner's turn ends the bars stand still
// for a moment ('heard'). While Jarvis thinks or works a step they draw together into a ring, so thinking never
// looks like a voice. What the state is in words is kept for screen readers only.
import { type CSSProperties, useEffect, useRef } from 'react';

import type { SignalState } from './notch.ts';
import { ownerBar } from './voice-level.ts';

const BARS = [0.45, 0.75, 1, 0.75, 0.45];

/** The states with no voice to follow, drawn as the turning ring. */
export function ringed(state: SignalState): boolean {
  return state === 'thinking' || state === 'working';
}

/** The states whose bars follow the voice heard now. */
function following(state: SignalState): boolean {
  return state === 'listening' || state === 'hearing' || state === 'answering';
}

export function NotchSignal({
  state,
  level = null,
  label,
}: {
  state: SignalState;
  /** How loud the voice heard now is, from 0 to 1, read once a frame; null while the voice is off. */
  level?: (() => number) | null;
  /** The state in words, for screen readers. */
  label: string;
}) {
  const shape = useRef<HTMLSpanElement>(null);
  const follow = following(state);
  const owner = state === 'hearing';

  useEffect(() => {
    const element = shape.current;
    if (!element || !level || !follow) return;
    const bars = [...element.children] as HTMLElement[];
    let frame = requestAnimationFrame(function draw(time) {
      const now = level();
      if (owner) bars.forEach((bar, index) => bar.style.setProperty('--level', ownerBar(now, index, time).toFixed(3)));
      else element.style.setProperty('--level', now.toFixed(3));
      frame = requestAnimationFrame(draw);
    });
    return () => {
      cancelAnimationFrame(frame);
      element.style.removeProperty('--level');
      for (const bar of bars) bar.style.removeProperty('--level');
    };
  }, [level, follow, owner]);

  return (
    <span
      ref={shape}
      className="notch-signal"
      data-state={state}
      data-ring={ringed(state) ? '' : undefined}
      role="img"
      aria-label={`Jarvis: ${label}`}
    >
      {BARS.map((weight, index) => (
        <span
          // A fixed row of bars.
          key={index}
          className="notch-bar"
          // The owner's voice sets each bar's own height (ownerBar), so its weight stays out of it.
          style={{ '--weight': owner ? 1 / 1.4 : weight, '--index': index } as CSSProperties}
          aria-hidden
        />
      ))}
    </span>
  );
}
