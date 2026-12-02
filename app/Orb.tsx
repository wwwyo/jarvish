// The assistant at the top of the panel: one round shape whose colour and movement say what Jarvis is doing
// (idle, thinking, working a step such as a search, answering, waiting on the owner). While the voice is on,
// it also swells with how loud the voices are (voice-level.ts says whose). The words for the step itself are
// in the panel's bottom-left corner (StatusBar.tsx).
import { useEffect, useRef } from 'react';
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

export function Orb({
  state,
  small = false,
  level = null,
}: {
  state: OrbState;
  small?: boolean;
  /** How loud the voices are now, from 0 to 1, read once a frame; null while the voice is off. */
  level?: (() => number) | null;
}) {
  const t = useMessages();
  const shape = useRef<HTMLDivElement>(null);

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
    <div
      ref={shape}
      className="orb"
      data-state={state}
      data-small={small ? '' : undefined}
      data-voice={level ? '' : undefined}
      role="img"
      aria-label={`Jarvis: ${t[WORDS[state]] as string}`}
    >
      <span className="orb-ring" aria-hidden />
      <span className="orb-core" aria-hidden />
      <span className="orb-orbit" aria-hidden />
    </div>
  );
}
