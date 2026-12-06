import { listen } from '@tauri-apps/api/event';
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef } from 'react';

import { EVENTS } from '../src/desktop.ts';
import { type EdgeSide, TAB_WIDTH, tabHeight } from './edge.ts';
import { closesOnKey } from './type-box.ts';
import { useLinger } from './use-linger.ts';
import { hideEdge, placeEdge } from './wrapper.ts';

const OPEN_MAX_HEIGHT = 720;
const SCREEN_MARGIN = 8;
const FOLD_MS = 220;

export function Edge({
  side,
  label,
  openLabel,
  closeLabel,
  dots,
  listWidth,
  shown,
  open,
  onOpen,
  onClose,
  children,
}: {
  side: EdgeSide;
  label: string;
  openLabel: string;
  closeLabel: string;
  dots: readonly string[];
  listWidth: number;
  shown: boolean;
  open: boolean;
  onOpen: () => void;
  onClose: (giveBack: boolean) => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const opened = shown && open;
  const unfolded = useLinger(opened, FOLD_MS);
  const height = tabHeight(dots.length);

  const closeElsewhere = useRef<() => void>(() => undefined);
  closeElsewhere.current = () => {
    if (open) onClose(false);
  };
  useEffect(() => {
    const stop = listen(EVENTS.elsewhere, () => closeElsewhere.current());
    return () => void stop.then((unlisten) => unlisten()).catch(() => undefined);
  }, []);

  const key = unfolded ? 'open' : `closed-${height}`;
  useLayoutEffect(() => {
    if (!shown) {
      void hideEdge().catch(() => undefined);
      return;
    }
    const element = box.current;
    if (!element) return;
    let placed = '';
    const place = () => {
      const size = element.getBoundingClientRect();
      const next = `${Math.ceil(size.width)}x${Math.ceil(size.height)}`;
      if (next === placed) return;
      placed = next;
      void placeEdge(Math.ceil(size.width), Math.ceil(size.height)).catch(() => undefined);
    };
    const watch = new ResizeObserver(place);
    watch.observe(element);
    place();
    const moved = listen(EVENTS.displayMoved, () => {
      placed = '';
      place();
    });
    return () => {
      watch.disconnect();
      void moved.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [shown, key]);

  if (!shown) return null;

  return (
    <div
      ref={box}
      className="edge-frame"
      data-side={side}
      data-closed={open ? undefined : ''}
      style={
        {
          '--tab-width': `${TAB_WIDTH}px`,
          '--tab-height': `${height}px`,
          '--list-width': `${listWidth}px`,
          '--list-height': `${Math.min(OPEN_MAX_HEIGHT, window.screen.availHeight - SCREEN_MARGIN)}px`,
        } as CSSProperties
      }
      onClick={open ? undefined : onOpen}
    >
      <span className="edge-ear" data-ear="top" aria-hidden />
      <main
        className="edge"
        aria-label={label}
        data-open={unfolded ? '' : undefined}
        data-closing={unfolded && !opened ? '' : undefined}
        onKeyDown={(event) => {
          if (!closesOnKey(event.key, event.nativeEvent.isComposing || event.keyCode === 229)) return;
          event.preventDefault();
          onClose(true);
        }}
      >
        <button
          type="button"
          className="edge-toggle"
          aria-expanded={open}
          aria-label={open ? closeLabel : openLabel}
          onClick={(event) => {
            if (!open) return;
            event.stopPropagation();
            onClose(true);
          }}
        >
          <span className="edge-dots" aria-hidden>
            {dots.map((dot) => (
              <span key={dot} className="edge-dot" />
            ))}
          </span>
        </button>
        {unfolded ? children : null}
      </main>
      <span className="edge-ear" data-ear="bottom" aria-hidden />
    </div>
  );
}
