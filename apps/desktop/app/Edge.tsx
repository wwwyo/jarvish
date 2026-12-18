import { EVENTS } from '@navie/shared/desktop.ts';
import { listen } from '@tauri-apps/api/event';
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { boxesWithin, type EdgeSide, TAB_WIDTH, tabHeight } from './edge.ts';
import { useMessages, type Word } from './i18n/index.ts';
import { closesOnKey } from './type-box.ts';
import { useLinger } from './use-linger.ts';
import { hideEdge, placeEdge } from './wrapper.ts';

const OPEN_MAX_HEIGHT = 720;
const SCREEN_MARGIN = 8;
const FOLD_MS = 220;
const PEEK_MS = 180;
const LEAVE_MS = 400;
const HALO = 1;

export function Edge({
  side,
  name,
  dots,
  listWidth,
  shown,
  open,
  onOpen,
  onClose,
  beside,
  onBesideClose,
  children,
}: {
  side: EdgeSide;
  name: Word;
  dots: readonly string[];
  listWidth: number;
  shown: boolean;
  open: boolean;
  onOpen: () => void;
  onClose: (giveBack: boolean) => void;
  beside?: ReactNode;
  onBesideClose?: () => void;
  children: ReactNode;
}) {
  const t = useMessages();
  const box = useRef<HTMLDivElement>(null);
  const opened = shown && open;
  const unfolded = useLinger(opened, FOLD_MS);
  const height = tabHeight(dots.length);
  const [pointed, setPointed] = useState(false);
  const near = useLinger(pointed, LEAVE_MS);
  const peeking = shown && (open || near);
  const drawn = useLinger(peeking || unfolded, PEEK_MS);

  useEffect(() => {
    const stop = listen<boolean>(EVENTS.edgeNear, (event) => setPointed(event.payload === true));
    return () => void stop.then((unlisten) => unlisten()).catch(() => undefined);
  }, []);

  const closeElsewhere = useRef<() => void>(() => undefined);
  closeElsewhere.current = () => {
    if (open) onClose(false);
  };
  useEffect(() => {
    const stop = listen(EVENTS.elsewhere, () => closeElsewhere.current());
    return () => void stop.then((unlisten) => unlisten()).catch(() => undefined);
  }, []);

  const besideShown = Boolean(unfolded && opened && beside);
  const key = unfolded ? `open-${besideShown}` : `closed-${height}`;
  useLayoutEffect(() => {
    if (!drawn) {
      void hideEdge().catch(() => undefined);
      return;
    }
    const element = box.current;
    if (!element) return;
    let placed = '';
    const place = () => {
      const size = element.getBoundingClientRect();
      const parts = boxesWithin(
        element,
        [...element.children].filter((child) => child instanceof HTMLElement),
      );
      const next = `${Math.ceil(size.width)}x${Math.ceil(size.height)} ${JSON.stringify(parts)}`;
      if (next === placed) return;
      placed = next;
      void placeEdge(Math.ceil(size.width), Math.ceil(size.height), parts).catch(() => undefined);
    };
    const watch = new ResizeObserver(place);
    watch.observe(element);
    for (const child of element.children) watch.observe(child);
    place();
    const moved = listen(EVENTS.displayMoved, () => {
      placed = '';
      place();
    });
    return () => {
      watch.disconnect();
      void moved.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [drawn, key]);

  if (!drawn) return null;

  return (
    <div
      ref={box}
      className="edge-halo"
      data-side={side}
      style={
        {
          '--tab-width': `${TAB_WIDTH}px`,
          '--tab-height': `${height}px`,
          '--list-width': `${listWidth}px`,
          '--list-height': `${Math.min(OPEN_MAX_HEIGHT, window.screen.availHeight - SCREEN_MARGIN) - 2 * HALO}px`,
        } as CSSProperties
      }
      onClick={(event) => {
        if (event.target === event.currentTarget) closeElsewhere.current();
      }}
      onKeyDown={(event) => {
        if (!closesOnKey(event.key, event.nativeEvent.isComposing || event.keyCode === 229)) return;
        event.preventDefault();
        if (beside && onBesideClose) onBesideClose();
        else onClose(true);
      }}
    >
      {unfolded && opened && beside ? <div className="edge-beside">{beside}</div> : null}
      <div
        className="edge-frame"
        data-side={side}
        data-closed={open ? undefined : ''}
        data-hiding={peeking || unfolded ? undefined : ''}
        onClick={open ? undefined : onOpen}
      >
        <span className="edge-ear" data-ear="top" aria-hidden />
        <main
          className="edge"
          aria-label={t[name]}
          data-open={unfolded ? '' : undefined}
          data-closing={unfolded && !opened ? '' : undefined}
        >
          <button
            type="button"
            className="edge-toggle"
            aria-expanded={open}
            aria-label={t[name]}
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
    </div>
  );
}
