// The signal at the left of the notch: five short bars whose colour and movement say what Jarvis is doing
// (listening, thinking, working a step, answering, waiting on the owner). While the voice is on they rise and
// fall with how loud the voices are (voice-level.ts says whose); without the voice they lie flat.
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

export function NotchSignal({
  state,
  level = null,
}: {
  state: OrbState;
  /** How loud the voices are now, from 0 to 1, read once a frame; null while the voice is off. */
  level?: (() => number) | null;
}) {
  const t = useMessages();
  const shape = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const element = shape.current;
    if (!element || !level) return;
    let frame = requestAnimationFrame(function draw() {
      element.style.setProperty('--level', level().toFixed(3));
      frame = requestAnimationFrame(draw);
    });
    return () => {
      cancelAnimationFrame(frame);
      element.style.removeProperty('--level');
    };
  }, [level]);

  return (
    <span
      ref={shape}
      className="notch-signal"
      data-state={state}
      data-voice={level ? '' : undefined}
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
