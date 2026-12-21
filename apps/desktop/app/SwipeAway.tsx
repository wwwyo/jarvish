import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';

import { fingerY, type ScrollBox, scrollTakes, Swipe, SWIPE_OUT_MS, SWIPE_QUIET_MS } from './swipe-away.ts';

const AWAY_PAST = 40;

type Phase = 'still' | 'moving' | 'back' | 'away';

interface Gesture {
  swipe: Swipe;
  deltaY: number;
  scrolls: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
}

function invertedFromDevice(event: WheelEvent): boolean {
  const inverted = (event as WheelEvent & { webkitDirectionInvertedFromDevice?: boolean })
    .webkitDirectionInvertedFromDevice;
  return inverted ?? true;
}

function scrollBoxes(from: EventTarget | null): ScrollBox[] {
  const boxes: ScrollBox[] = [];
  for (let element = from instanceof Element ? from : null; element; element = element.parentElement) {
    const overflow = getComputedStyle(element).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && element.scrollHeight > element.clientHeight)
      boxes.push(element);
  }
  return boxes;
}

export function SwipeAway({
  onAway,
  awayAfterMs = null,
  children,
}: {
  onAway: () => void;
  awayAfterMs?: number | null;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [look, setLook] = useState<{ phase: Phase; offset: number; height: number }>({
    phase: 'still',
    offset: 0,
    height: 1,
  });
  const phase = look.phase;
  const gesture = useRef<Gesture | null>(null);
  const away = useRef(onAway);
  away.current = onAway;
  const gone = phase === 'away';
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = pointed || focused || phase !== 'still';

  useEffect(() => {
    if (!gone) return;
    const timer = setTimeout(() => away.current(), SWIPE_OUT_MS);
    return () => clearTimeout(timer);
  }, [gone]);

  useEffect(() => () => clearTimeout(gesture.current?.timer), []);

  const height = () => box.current?.getBoundingClientRect().height || 1;
  const show = (next: Phase, offset: number) => setLook({ phase: next, offset, height: height() });
  const leave = () => show('away', -(height() + AWAY_PAST));
  const leaveNow = useRef(leave);
  leaveNow.current = leave;

  useEffect(() => {
    if (awayAfterMs === null || held) return;
    const timer = setTimeout(() => leaveNow.current(), awayAfterMs);
    return () => clearTimeout(timer);
  }, [awayAfterMs, held]);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (gone) return;
      const current = gesture.current ?? { swipe: new Swipe(), deltaY: 0, scrolls: false, timer: undefined };
      clearTimeout(current.timer);
      current.timer = setTimeout(() => {
        gesture.current = null;
        if (current.scrolls) return;
        const result = current.swipe.end(height());
        if (result === 'away') leave();
        else if (result === 'back') show('back', 0);
      }, SWIPE_QUIET_MS);
      gesture.current = current;
      if (current.scrolls) return;
      const locked = current.swipe.vertical;
      current.deltaY += event.deltaY;
      const shown = current.swipe.move(event.deltaX, fingerY(event.deltaY, invertedFromDevice(event)));
      if (shown === null) return;
      if (!locked && scrollTakes(scrollBoxes(event.target), current.deltaY > 0)) {
        current.scrolls = true;
        return;
      }
      event.preventDefault();
      show('moving', shown);
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  });

  const style = {
    transform: look.offset === 0 ? undefined : `translateY(${look.offset}px)`,
    opacity: look.offset < 0 ? Math.max(0, 1 + look.offset / look.height) : undefined,
  } satisfies CSSProperties;

  return (
    <div
      ref={box}
      className="swipe-away"
      data-phase={phase}
      style={style}
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
      onTransitionEnd={(event) => {
        if (event.target === event.currentTarget && phase === 'back') setLook((was) => ({ ...was, phase: 'still' }));
      }}
    >
      {children}
    </div>
  );
}
