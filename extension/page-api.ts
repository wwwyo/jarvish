import type { Direction } from '../src/chrome.ts';

export type PageFailure = { ok: false; code: 'STALE_REF' | 'BAD_STEP'; message: string };
export type PageAnswer<T> = ({ ok: true } & T) | PageFailure;

export interface PageApi {
  read(all: boolean): { url: string; title: string; snapshot: string; cut: boolean };
  point(ref: string): PageAnswer<{ x: number; y: number }>;
  focus(ref: string, selectAll: boolean): PageAnswer<object>;
  choose(ref: string, option: string): PageAnswer<{ chosen: string }>;
  checked(ref: string): PageAnswer<{ checked: boolean | null; radio: boolean }>;
  scroll(ref: string | null, direction: Direction): PageAnswer<object>;
}

export interface PageGlobal {
  jarvisPage?: PageApi;
}
