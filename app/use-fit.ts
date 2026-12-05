import { type RefObject, useEffect } from 'react';

import { WINDOWS } from '../src/desktop.ts';
import { fitView } from './wrapper.ts';

const VISUAL_VIEW_WIDTH = 680;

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

export function viewWidth(hasVisual: boolean): number {
  return hasVisual ? VISUAL_VIEW_WIDTH : WINDOWS.viewWidth;
}
