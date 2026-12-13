import { type RefObject, useEffect } from 'react';

import { WINDOWS } from '../src/desktop.ts';
import { fitBeside } from './wrapper.ts';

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
        void fitBeside(width, height).catch(() => undefined);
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

export const SPACE_WIDTH = WINDOWS.spaceWidth;
export const SPACE_HEIGHT = WINDOWS.spaceHeight;
