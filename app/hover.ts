import { listen } from '@tauri-apps/api/event';

import { EVENTS } from '../src/desktop.ts';

export const HOVER = 'data-hover';

export function lineage<T extends { parentElement: T | null }>(element: T | null): T[] {
  const line: T[] = [];
  for (let at = element; at; at = at.parentElement) line.push(at);
  return line;
}

export function crossing<T>(before: T[], after: T[]): { left: T[]; entered: T[] } {
  return {
    left: before.filter((it) => !after.includes(it)),
    entered: after.filter((it) => !before.includes(it)),
  };
}

const pointerEvent = (type: string, relatedTarget: Element | null) =>
  new PointerEvent(type, { bubbles: true, composed: true, relatedTarget, pointerType: 'mouse', isPrimary: true });

export function followPointer(): void {
  let under: Element | null = null;
  void listen<[number, number] | null>(EVENTS.pointerAt, ({ payload }) => {
    const next = payload ? document.elementFromPoint(payload[0], payload[1]) : null;
    if (next === under) return;
    const { left, entered } = crossing(lineage(under), lineage(next));
    for (const element of left) element.removeAttribute(HOVER);
    for (const element of entered) element.setAttribute(HOVER, '');
    under?.dispatchEvent(pointerEvent('pointerout', next));
    next?.dispatchEvent(pointerEvent('pointerover', under));
    under = next;
  }).catch(() => undefined);
}
