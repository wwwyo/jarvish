import { APP_ID, APP_NAME } from '@navie/shared/desktop.ts';
import { MAX_IMAGE_BASE64 } from '@navie/shared/images.ts';
import { z } from 'zod';

import type { Selection } from '../selection.ts';
import type { Driver, DriverContent } from './cua.ts';
import type { Decision } from './policy.ts';

export const SNAPSHOT_SESSION = 'navie/look';
export const SNAPSHOT_IMAGE_EDGE = 1600;
export const MAX_SNAPSHOT_TEXT = 12_000;
const MAX_ROW_TEXT = 1_000;
const UNDER_ROWS = 3;
export const DRIVER_ELEMENT_LIMIT = 250;
const SECURE = 'AXSecureTextField';
const OWN_NAMES = [APP_NAME, APP_ID].map((name) => name.toLowerCase());

const finite = z.number().finite();
const pointSchema = z.object({ x: finite, y: finite });
export type Point = z.output<typeof pointSchema>;

const boundsSchema = z.object({ x: finite, y: finite, width: finite, height: finite });
const listedSchema = z.object({
  windows: z.array(
    z.object({
      window_id: z.number().int(),
      pid: z.number().int(),
      app_name: z.string().catch(''),
      title: z.string().nullable().catch(null),
      bounds: boundsSchema,
      layer: z.number().catch(0),
      z_index: z.number().nullable().catch(null),
      is_on_screen: z.boolean().catch(false),
      on_current_space: z.boolean().nullable().catch(null),
      kind: z.string().optional().catch(undefined),
    }),
  ),
});
export type Listed = z.output<typeof listedSchema>['windows'][number];

const rowSchema = z.object({
  role: z.string().catch(''),
  subrole: z.string().optional().catch(undefined),
  label: z.string().optional().catch(undefined),
  value: z.string().optional().catch(undefined),
  frame: z.object({ x: finite, y: finite, w: finite, h: finite }).optional().catch(undefined),
});
const stateSchema = z.object({
  elements: z.array(z.unknown()).catch([]),
  observations: z.array(z.unknown()).catch([]),
});

export interface Row {
  role: string;
  text: string;
  frame: { x: number; y: number; w: number; h: number } | null;
}

export interface ScreenSnapshot {
  app: string;
  window: string | null;
  pointer: Point | null;
  selected: string | null;
  rows: Row[];
  partial: boolean;
  image: { data: string; mimeType: string } | null;
}

export type Snapshotted = { ok: true; snapshot: ScreenSnapshot | null } | { ok: false; message: string };

export interface Target {
  window: Listed;
  pointer: Point | null;
}

export type Targeted = { ok: true; target: Target | null } | { ok: false; message: string };

export interface Snapshot {
  target(): Promise<Targeted>;
  take(): Promise<Snapshotted>;
}

export interface Reader {
  driver: Driver;
  ownPids: readonly number[];
  selection: Selection;
}

export function snapshotFor(reader: Reader, pointer: Point, look: Decision): Snapshot {
  let aimed: Promise<Targeted> | null = null;
  let taken: Promise<Snapshotted> | null = null;
  const target = () => (aimed ??= aim(reader, pointer));
  const take = () =>
    (taken ??= target().then((targeted) =>
      targeted.ok && targeted.target
        ? read(reader, targeted.target)
        : targeted.ok
          ? { ok: true, snapshot: null }
          : targeted,
    ));
  if (look === 'allow') void take();
  if (look === 'ask') void target();
  return { target, take };
}

async function aim({ driver, ownPids }: Reader, pointer: Point): Promise<Targeted> {
  try {
    const listed = await driver.call('list_windows', {});
    if (!listed.ok) return { ok: false, message: listed.message };
    const windows = listedSchema.safeParse(listed.structured);
    if (!windows.success) return { ok: false, message: textOf(listed.content) || 'Cua Driver listed no windows.' };
    return { ok: true, target: meant(windows.data.windows, pointer, ownPids) };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

async function read({ driver, selection }: Reader, target: Target): Promise<Snapshotted> {
  try {
    const selected = selection(target.window.pid, target.window.bounds).catch(() => null);
    const state = await driver.call('get_window_state', {
      session: SNAPSHOT_SESSION,
      pid: target.window.pid,
      window_id: target.window.window_id,
      tree_format: 'elements',
      screenshot_format: 'jpeg',
      max_image_dimension: SNAPSHOT_IMAGE_EDGE,
    });
    if (!state.ok) return { ok: false, message: state.message };
    if (state.isError) return { ok: false, message: textOf(state.content) || 'Cua Driver could not read the window.' };
    const parsed = stateSchema.safeParse(state.structured ?? {});
    const rows = parsed.success ? [...parsed.data.elements, ...parsed.data.observations].flatMap(rowOf) : [];
    const image = state.content.find(
      (part): part is { type: 'image'; data: string; mimeType: string } =>
        part.type === 'image' &&
        typeof part.data === 'string' &&
        typeof part.mimeType === 'string' &&
        part.data.length <= MAX_IMAGE_BASE64,
    );
    return {
      ok: true,
      snapshot: {
        app: target.window.app_name,
        window: titleOf(target.window),
        pointer: target.pointer,
        selected: (await selected)?.trim() || null,
        rows,
        partial: parsed.success && parsed.data.elements.length >= DRIVER_ELEMENT_LIMIT,
        image: image ? { data: image.data, mimeType: image.mimeType } : null,
      },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

export function titleOf(window: Listed): string | null {
  return window.title?.trim() || null;
}

export function meant(
  windows: readonly Listed[],
  pointer: Point | null,
  ownPids: readonly number[],
): { window: Listed; pointer: Point | null } | null {
  const shown = windows
    .filter(
      (window) =>
        window.is_on_screen &&
        window.on_current_space !== false &&
        window.kind === undefined &&
        window.bounds.width > 0 &&
        window.bounds.height > 0,
    )
    .sort((a, b) => (b.z_index ?? -1) - (a.z_index ?? -1));
  const own = (window: Listed) =>
    ownPids.includes(window.pid) || OWN_NAMES.includes(window.app_name.trim().toLowerCase());
  const others = shown.filter((window) => window.layer === 0 && !own(window));
  const under = (window: Listed) => pointer !== null && contains(window.bounds, pointer);
  const chosen = others.find(under) ?? others[0];
  if (!chosen) return null;
  if (titleOf(chosen) !== null) return { window: chosen, pointer };
  const titled = others.filter((window) => window.pid === chosen.pid && titleOf(window) !== null);
  return { window: titled.find(under) ?? titled[0] ?? chosen, pointer };
}

export function lookedAt(snapshot: ScreenSnapshot): {
  app: string;
  window: string | null;
  selected?: string;
  under: { role: string; text: string }[];
  around: { role: string; text: string }[];
  cut?: true;
  partial?: true;
} {
  const { pointer } = snapshot;
  const under = pointer
    ? snapshot.rows
        .filter((row) => row.frame !== null && contains(boundsOf(row.frame), pointer))
        .sort((a, b) => area(a) - area(b))
        .slice(0, UNDER_ROWS)
        .map(({ role, text }) => ({ role, text }))
    : [];
  const ordered = pointer
    ? [...snapshot.rows].sort((a, b) => distance(a, pointer) - distance(b, pointer))
    : snapshot.rows;
  const around: { role: string; text: string }[] = [];
  let cut = (snapshot.selected?.length ?? 0) > MAX_SNAPSHOT_TEXT;
  const selected = snapshot.selected?.slice(0, MAX_SNAPSHOT_TEXT);
  let used = under.reduce((sum, row) => sum + row.text.length, selected?.length ?? 0);
  for (const row of ordered) {
    if (used + row.text.length > MAX_SNAPSHOT_TEXT) {
      cut = true;
      break;
    }
    used += row.text.length;
    around.push({ role: row.role, text: row.text });
  }
  return {
    app: snapshot.app,
    window: snapshot.window,
    ...(selected ? { selected } : {}),
    under,
    around,
    ...(cut ? { cut: true as const } : {}),
    ...(snapshot.partial ? { partial: true as const } : {}),
  };
}

function rowOf(entry: unknown): Row[] {
  const parsed = rowSchema.safeParse(entry);
  if (!parsed.success) return [];
  const { role, subrole, label, value, frame } = parsed.data;
  if (role === SECURE || subrole === SECURE) return [];
  const parts = [label, value].map((part) => part?.trim() ?? '').filter((part) => part !== '');
  const text = [...new Set(parts)].join(': ');
  if (text === '') return [];
  return [
    {
      role,
      text: text.length > MAX_ROW_TEXT ? `${text.slice(0, MAX_ROW_TEXT - 1)}…` : text,
      frame: frame ?? null,
    },
  ];
}

function textOf(content: readonly DriverContent[]): string {
  return content
    .flatMap((part) => (part.type === 'text' && typeof part.text === 'string' ? [part.text] : []))
    .join('\n')
    .slice(0, 500);
}

function boundsOf(frame: { x: number; y: number; w: number; h: number }) {
  return { x: frame.x, y: frame.y, width: frame.w, height: frame.h };
}

function contains(bounds: { x: number; y: number; width: number; height: number }, point: Point): boolean {
  return (
    point.x >= bounds.x &&
    point.y >= bounds.y &&
    point.x <= bounds.x + bounds.width &&
    point.y <= bounds.y + bounds.height
  );
}

function area(row: Row): number {
  return row.frame ? row.frame.w * row.frame.h : Number.POSITIVE_INFINITY;
}

function distance(row: Row, point: Point): number {
  if (!row.frame) return Number.POSITIVE_INFINITY;
  const dx = Math.max(row.frame.x - point.x, 0, point.x - (row.frame.x + row.frame.w));
  const dy = Math.max(row.frame.y - point.y, 0, point.y - (row.frame.y + row.frame.h));
  return Math.hypot(dx, dy);
}
