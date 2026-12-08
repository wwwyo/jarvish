import { type CSSProperties, useEffect, useRef } from 'react';

import type { Destination } from './dictation.ts';
import type { SignalState } from './notch.ts';
import { jarvisBar, ownerBar } from './voice-level.ts';

const BARS = [0.45, 0.75, 1, 0.75, 0.45];

export function ringed(state: SignalState): boolean {
  return state === 'thinking' || state === 'working';
}

function following(state: SignalState): boolean {
  return state === 'listening' || state === 'hearing' || state === 'answering';
}

export function NotchSignal({
  state,
  level = null,
  label,
  into = 'jarvis',
}: {
  state: SignalState;
  level?: (() => number) | null;
  label: string;
  into?: Destination['kind'];
}) {
  const shape = useRef<HTMLSpanElement>(null);
  const follow = following(state);
  const owner = state === 'hearing';
  const perBar = owner ? ownerBar : state === 'answering' ? jarvisBar : null;

  useEffect(() => {
    const element = shape.current;
    if (!element || !level || !follow) return;
    const bars = [...element.children] as HTMLElement[];
    let frame = requestAnimationFrame(function draw(time) {
      const now = level();
      if (perBar) bars.forEach((bar, index) => bar.style.setProperty('--level', perBar(now, index, time).toFixed(3)));
      else element.style.setProperty('--level', now.toFixed(3));
      frame = requestAnimationFrame(draw);
    });
    return () => {
      cancelAnimationFrame(frame);
      element.style.removeProperty('--level');
      for (const bar of bars) bar.style.removeProperty('--level');
    };
  }, [level, follow, perBar]);

  return (
    <span
      ref={shape}
      className="notch-signal"
      data-state={state}
      data-ring={ringed(state) ? '' : undefined}
      data-into={into === 'jarvis' ? undefined : into}
      role="img"
      aria-label={`Jarvis: ${label}`}
    >
      {BARS.map((weight, index) => (
        <span
          key={index}
          className="notch-bar"
          style={{ '--weight': perBar ? 1 / 1.4 : weight, '--index': index } as CSSProperties}
          aria-hidden
        />
      ))}
    </span>
  );
}
