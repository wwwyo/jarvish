import { FETCH_METHODS } from '../src/ui/frame.ts';
import type { Work } from '../src/work.ts';
import type { FrameMethod } from '../wrapper/events.ts';

export const IFRAME = {
  say: 'jarvisSay',
  works: 'jarvisWorks',
  fetch: 'jarvisFetch',
  fetched: 'jarvisFetched',
  errors: 'jarvisErrors',
} as const;

export type IframeMethod = FrameMethod | 'at';

export interface HeldPart {
  ref: string;
  component: string;
  text: string;
  depth: number;
}

const UNREAD = '[data-agent-hidden], [data-agent-secret], input, select, textarea, [hidden], [aria-hidden="true"]';

export function readable(element: Element): string {
  if (element.closest(UNREAD)) return '';
  const copy = element.cloneNode(true) as Element;
  for (const unread of copy.querySelectorAll(UNREAD)) unread.remove();
  return copy.textContent ?? '';
}

export function innermostFirst(held: readonly HeldPart[]): { ref: string; component: string; text: string }[] {
  return held.toSorted((a, b) => b.depth - a.depth).map(({ ref, component, text }) => ({ ref, component, text }));
}

export interface Area {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Shares {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function shareBox(given: unknown): Shares | null {
  if (!given || typeof given !== 'object') return null;
  const { x, y, w, h } = given as Record<string, unknown>;
  if (![x, y, w, h].every((it) => typeof it === 'number' && it >= 0 && it <= 1)) return null;
  return { x, y, w, h } as Shares;
}

export function overlapping<T extends { rect: Area }>(parts: readonly T[], area: Area): T[] {
  return parts.filter(
    ({ rect }) =>
      rect.left <= area.right && rect.right >= area.left && rect.top <= area.bottom && rect.bottom >= area.top,
  );
}

export function innermost<T extends { element: { contains(other: unknown): boolean } }>(parts: readonly T[]): T[] {
  return parts.filter(
    ({ element }) => !parts.some((other) => other.element !== element && element.contains(other.element)),
  );
}

export const MAX_SAY = 200;
export const MAX_IFRAME_ERRORS = 10;
export const MAX_IFRAME_ERROR = 500;
const MAX_FETCH_URL = 4_000;
const MAX_FETCH_HEADERS = 30;
const MAX_FETCH_BODY = 200_000;

export interface IframeFetch {
  id: string;
  url: string;
  method: (typeof FETCH_METHODS)[number];
  headers: Record<string, string>;
  body?: string;
}

export type IframeFetched =
  | { id: string; status: number; statusText: string; headers: Record<string, string>; body: string }
  | { id: string; error: string };

export type IframeWork = Pick<Work, 'id' | 'title' | 'kind' | 'state' | 'steps' | 'total' | 'lastStep'>;

export function iframeWorks(works: ReadonlyMap<string, Work>): IframeWork[] {
  return [...works.values()]
    .reverse()
    .map(({ id, title, kind, state, steps, total, lastStep }) => ({ id, title, kind, state, steps, total, lastStep }));
}

export function saidInIframe(data: unknown, activated: boolean): string | null {
  if (!activated || !data || typeof data !== 'object') return null;
  const text = (data as Record<string, unknown>)[IFRAME.say];
  if (typeof text !== 'string') return null;
  const said = text.trim();
  return said.length > 0 && said.length <= MAX_SAY ? said : null;
}

export function fetchInIframe(data: unknown): IframeFetch | null {
  if (!data || typeof data !== 'object') return null;
  const given = (data as Record<string, unknown>)[IFRAME.fetch];
  if (!given || typeof given !== 'object') return null;
  const { id, url, method, headers, body } = given as Record<string, unknown>;
  if (typeof id !== 'string' || id.length > 100) return null;
  if (typeof url !== 'string' || url.length > MAX_FETCH_URL) return null;
  if (!FETCH_METHODS.includes(method as IframeFetch['method'])) return null;
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return null;
  const entries = Object.entries(headers);
  if (entries.length > MAX_FETCH_HEADERS || entries.some(([, value]) => typeof value !== 'string')) return null;
  if (body !== undefined && (typeof body !== 'string' || body.length > MAX_FETCH_BODY)) return null;
  return {
    id,
    url,
    method: method as IframeFetch['method'],
    headers: Object.fromEntries(entries) as Record<string, string>,
    ...(body === undefined ? {} : { body }),
  };
}

export function errorsInIframe(data: unknown): string[] | null {
  if (!data || typeof data !== 'object') return null;
  const given = (data as Record<string, unknown>)[IFRAME.errors];
  if (!Array.isArray(given)) return null;
  const errors = given
    .filter((it): it is string => typeof it === 'string' && it.trim().length > 0)
    .slice(0, MAX_IFRAME_ERRORS)
    .map((it) => it.trim().slice(0, MAX_IFRAME_ERROR));
  return errors.length > 0 ? errors : null;
}
