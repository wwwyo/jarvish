import { FETCH_METHODS } from '@meow/shared/ui/frame.ts';

export const IFRAME = {
  say: 'meowSay',
  fetch: 'meowFetch',
  fetched: 'meowFetched',
} as const;

export const FRAMES_BEFORE_MEOW = 'jarvis';

export const MAX_SAY = 200;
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
