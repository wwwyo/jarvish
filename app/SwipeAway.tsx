import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';

import { fingerX, Swipe, SWIPE_OUT_MS, SWIPE_QUIET_MS } from './swipe-away.ts';

const KEEPS_ITS_POINTER = 'button, a, input, textarea, select, pre';
const AWAY_PAST = 40;
const HELD_MS = 60;

type Phase = 'still' | 'moving' | 'back' | 'away';

interface Drag {
  swipe: Swipe;
  pointer: number;
  x: number;
  y: number;
  at: number;
  velocity: number;
}

function invertedFromDevice(event: WheelEvent): boolean {
  const inverted = (event as WheelEvent & { webkitDirectionInvertedFromDevice?: boolean })
    .webkitDirectionInvertedFromDevice;
  return inverted ?? true;
}

export function SwipeAway({ onAway, children }: { onAway: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [look, setLook] = useState<{ phase: Phase; offset: number; width: number }>({
    phase: 'still',
    offset: 0,
    width: 1,
  });
  const phase = look.phase;
  const drag = useRef<Drag | null>(null);
  const wheel = useRef<{ swipe: Swipe; timer: ReturnType<typeof setTimeout> | undefined } | null>(null);
  const away = useRef(onAway);
  away.current = onAway;
  const gone = phase === 'away';

  useEffect(() => {
    if (!gone) return;
    const timer = setTimeout(() => away.current(), SWIPE_OUT_MS);
    return () => clearTimeout(timer);
  }, [gone]);

  useEffect(() => () => clearTimeout(wheel.current?.timer), []);

  const width = () => box.current?.getBoundingClientRect().width || 1;
  const show = (next: Phase, offset: number) => setLook({ phase: next, offset, width: width() });
  const finish = (swipe: Swipe, velocity: number) => {
    const result = swipe.end(width(), velocity);
    if (result === 'away') show('away', width() + AWAY_PAST);
    else if (result === 'back') show('back', 0);
  };

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (gone) return;
      const current = wheel.current ?? { swipe: new Swipe(), timer: undefined };
      clearTimeout(current.timer);
      const shown = current.swipe.move(fingerX(event.deltaX, invertedFromDevice(event)), event.deltaY);
      if (shown !== null) {
        event.preventDefault();
        show('moving', shown);
      }
      current.timer = setTimeout(() => {
        wheel.current = null;
        finish(current.swipe, 0);
      }, SWIPE_QUIET_MS);
      wheel.current = current;
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  });

  const style = {
    transform: look.offset === 0 ? undefined : `translateX(${look.offset}px)`,
    opacity: look.offset > 0 ? Math.max(0, 1 - look.offset / look.width) : undefined,
  } satisfies CSSProperties;

  return (
    <div
      ref={box}
      className="swipe-away"
      data-phase={phase}
      style={style}
      onPointerDown={(event) => {
        if (gone || event.button !== 0) return;
        if (event.target instanceof Element && event.target.closest(KEEPS_ITS_POINTER)) return;
        drag.current = {
          swipe: new Swipe(),
          pointer: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          at: event.timeStamp,
          velocity: 0,
        };
      }}
      onPointerMove={(event) => {
        const current = drag.current;
        if (!current || current.pointer !== event.pointerId) return;
        if (event.buttons === 0) {
          drag.current = null;
          if (current.swipe.horizontal) show('back', 0);
          return;
        }
        const elapsed = event.timeStamp - current.at;
        const dx = event.clientX - current.x;
        if (elapsed > 0) current.velocity = dx / elapsed;
        const shown = current.swipe.move(dx, event.clientY - current.y);
        current.x = event.clientX;
        current.y = event.clientY;
        current.at = event.timeStamp;
        if (shown === null) return;
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.setPointerCapture(event.pointerId);
          window.getSelection()?.removeAllRanges();
        }
        show('moving', shown);
      }}
      onPointerUp={(event) => {
        const current = drag.current;
        if (!current || current.pointer !== event.pointerId) return;
        drag.current = null;
        finish(current.swipe, event.timeStamp - current.at > HELD_MS ? 0 : current.velocity);
      }}
      onLostPointerCapture={() => {
        if (!drag.current) return;
        drag.current = null;
        show('back', 0);
      }}
      onPointerCancel={() => {
        if (!drag.current) return;
        drag.current = null;
        show('back', 0);
      }}
      onTransitionEnd={(event) => {
        if (event.target === event.currentTarget && phase === 'back') setLook((was) => ({ ...was, phase: 'still' }));
      }}
    >
      {children}
    </div>
  );
}
