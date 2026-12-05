// A window beside the panel (a subject's window, the context window) takes the size its page needs: the window is
// shown the moment it is asked for (src-tauri/src/views.rs), and the page measures what it shows and asks for that
// height, and for the width it wants.
import { type RefObject, useEffect } from 'react';

import { fitView } from './wrapper.ts';

/** Asks for `width` and the height of `content` (its padding included) whenever that height or the width changes. */
export function useFit(content: RefObject<HTMLElement | null>, width: number): void {
  useEffect(() => {
    const element = content.current;
    if (!element) return;
    let frame = 0;
    let last = '';
    const ask = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const height = Math.ceil(element.getBoundingClientRect().height);
        const key = `${width}:${height}`;
        if (key === last) return;
        last = key;
        void fitView(width, height).catch(() => undefined);
      });
    };
    const observer = new ResizeObserver(ask);
    observer.observe(element);
    ask();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [content, width]);
}

/** How wide a subject's window asks to be: room for a visual, or a narrow column for UI pieces alone. */
export function viewWidth(hasVisual: boolean): number {
  return hasVisual ? 680 : 420;
}
