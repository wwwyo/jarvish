import { EVENTS } from '@navie/shared/desktop.ts';
import { listen } from '@tauri-apps/api/event';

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

export const movesUnderPointer = (records: { type: string; attributeName: string | null }[]) =>
  records.some((it) => it.type === 'childList' || it.attributeName !== HOVER);

const pointerEvent = (type: string, relatedTarget: Element | null) =>
  new PointerEvent(type, { bubbles: true, composed: true, relatedTarget, pointerType: 'mouse', isPrimary: true });

export function followPointer(): void {
  let point: [number, number] | null = null;
  let under: Element | null = null;
  let marked: Element[] = [];
  let pending = 0;
  const hit = () => {
    pending = 0;
    const next = point ? document.elementFromPoint(point[0], point[1]) : null;
    if (next === under) return;
    const line = lineage(next);
    const { left, entered } = crossing(marked, line);
    for (const element of left) element.removeAttribute(HOVER);
    for (const element of entered) element.setAttribute(HOVER, '');
    under?.dispatchEvent(pointerEvent('pointerout', next));
    next?.dispatchEvent(pointerEvent('pointerover', under));
    under = next;
    marked = line;
  };
  const soon = () => {
    if (point && !pending) pending = requestAnimationFrame(hit);
  };
  void listen<[number, number] | null>(EVENTS.pointerAt, ({ payload }) => {
    point = payload;
    hit();
  }).catch(() => undefined);
  document.addEventListener('scroll', soon, { capture: true, passive: true });
  for (const type of ['transitionend', 'animationend']) document.addEventListener(type, soon, { capture: true });
  new MutationObserver((records) => {
    if (movesUnderPointer(records)) soon();
  }).observe(document.documentElement, { childList: true, attributes: true, subtree: true });
}
