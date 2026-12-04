// A window beside the panel (a subject's window, the context window) takes the size its page needs: the page
// measures what it shows and asks for that (src-tauri/src/views.rs), at the width it wants. The window is placed
// and shown the first time; later, only its height follows what is shown.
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
        const at = window.innerWidth;
        const key = `${width}:${height}:${at}`;
        if (key === last) return;
        last = key;
        void fitView(width, height, at).catch(() => undefined);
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
