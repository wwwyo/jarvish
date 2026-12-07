import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { STACK_CLOSE_MS, stackLayout } from './card-stack.ts';

export interface StackItem {
  key: string;
  node: ReactNode;
}

function sameHeights(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((height, index) => height === b[index]);
}

export function CardStack({ items }: { items: readonly StackItem[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [heights, setHeights] = useState<number[]>([]);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keys = items.map((item) => item.key).join('\n');

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => {
      const found = [...element.querySelectorAll<HTMLElement>(':scope > .card-stack-item > .card-stack-card')].map(
        (card) => card.offsetHeight,
      );
      setHeights((was) => (sameHeights(was, found) ? was : found));
    };
    measure();
    const watch = new ResizeObserver(measure);
    for (const card of element.querySelectorAll(':scope > .card-stack-item > .card-stack-card')) watch.observe(card);
    return () => watch.disconnect();
  }, [keys]);

  useEffect(() => {
    if (!box.current?.contains(document.activeElement)) setFocused(false);
  }, [keys]);

  useEffect(() => () => clearTimeout(closing.current), []);

  const open = hovered || focused;
  const layout = stackLayout(
    items.map((_, index) => heights[index] ?? 0),
    open,
  );
  const stacked = items.length > 1 && !open;

  useLayoutEffect(() => {
    if (!open && box.current) box.current.scrollTop = 0;
  }, [open]);

  return (
    <div
      ref={box}
      className="card-stack"
      aria-live="polite"
      style={{ height: layout.height }}
      onPointerEnter={() => {
        clearTimeout(closing.current);
        setHovered(true);
      }}
      onPointerLeave={() => {
        clearTimeout(closing.current);
        closing.current = setTimeout(() => setHovered(false), STACK_CLOSE_MS);
      }}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      {items.map((item, index) => {
        const card = layout.cards[index];
        return (
          <div
            key={item.key}
            className="card-stack-item"
            data-behind={index > 0 && stacked ? '' : undefined}
            aria-hidden={card && !card.shown ? true : undefined}
            style={{
              zIndex: items.length - index,
              transform: card ? `translateY(${card.y}px) scale(${card.scale})` : undefined,
              height: card?.height ?? undefined,
              opacity: card && !card.shown ? 0 : undefined,
            }}
          >
            <div className="card-stack-card">{item.node}</div>
          </div>
        );
      })}
    </div>
  );
}
