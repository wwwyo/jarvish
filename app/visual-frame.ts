import { FETCH_METHODS } from '../src/ui/visual.ts';
import type { Work } from '../src/work.ts';

export const FRAME = {
  say: 'jarvisSay',
  works: 'jarvisWorks',
  fetch: 'jarvisFetch',
  fetched: 'jarvisFetched',
  errors: 'jarvisErrors',
} as const;

export const MAX_SAY = 200;
export const MAX_FRAME_ERRORS = 10;
export const MAX_FRAME_ERROR = 500;
const MAX_FETCH_URL = 4_000;
const MAX_FETCH_HEADERS = 30;
const MAX_FETCH_BODY = 200_000;

export interface FrameFetch {
  id: string;
  url: string;
  method: (typeof FETCH_METHODS)[number];
  headers: Record<string, string>;
  body?: string;
}

export type FrameFetched =
  | { id: string; status: number; statusText: string; headers: Record<string, string>; body: string }
  | { id: string; error: string };

export type FrameWork = Pick<Work, 'id' | 'title' | 'kind' | 'state' | 'steps' | 'total' | 'lastStep'>;

export function frameWorks(works: ReadonlyMap<string, Work>): FrameWork[] {
  return [...works.values()]
    .reverse()
    .map(({ id, title, kind, state, steps, total, lastStep }) => ({ id, title, kind, state, steps, total, lastStep }));
}

export function saidInFrame(data: unknown, activated: boolean): string | null {
  if (!activated || !data || typeof data !== 'object') return null;
  const text = (data as Record<string, unknown>)[FRAME.say];
  if (typeof text !== 'string') return null;
  const said = text.trim();
  return said.length > 0 && said.length <= MAX_SAY ? said : null;
}

export function fetchInFrame(data: unknown): FrameFetch | null {
  if (!data || typeof data !== 'object') return null;
  const given = (data as Record<string, unknown>)[FRAME.fetch];
  if (!given || typeof given !== 'object') return null;
  const { id, url, method, headers, body } = given as Record<string, unknown>;
  if (typeof id !== 'string' || id.length > 100) return null;
  if (typeof url !== 'string' || url.length > MAX_FETCH_URL) return null;
  if (!FETCH_METHODS.includes(method as FrameFetch['method'])) return null;
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) return null;
  const entries = Object.entries(headers);
  if (entries.length > MAX_FETCH_HEADERS || entries.some(([, value]) => typeof value !== 'string')) return null;
  if (body !== undefined && (typeof body !== 'string' || body.length > MAX_FETCH_BODY)) return null;
  return {
    id,
    url,
    method: method as FrameFetch['method'],
    headers: Object.fromEntries(entries) as Record<string, string>,
    ...(body === undefined ? {} : { body }),
  };
}

export function errorsInFrame(data: unknown): string[] | null {
  if (!data || typeof data !== 'object') return null;
  const given = (data as Record<string, unknown>)[FRAME.errors];
  if (!Array.isArray(given)) return null;
  const errors = given
    .filter((it): it is string => typeof it === 'string' && it.trim().length > 0)
    .slice(0, MAX_FRAME_ERRORS)
    .map((it) => it.trim().slice(0, MAX_FRAME_ERROR));
  return errors.length > 0 ? errors : null;
}
