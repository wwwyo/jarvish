import { FRAME_SIZE, type FrameBox, PLACE_LIMIT } from '../src/ui/frame.ts';
import {
  type Mark,
  MARK_ID,
  type MarkBody,
  type MarkKind,
  MAX_MARK_POINTS,
  MAX_MARK_SIZE,
  MAX_MARK_TEXT,
  MAX_MARKS,
} from '../src/ui/mark.ts';

export const CANVAS_TOOLS = [
  'operate',
  'selection',
  'hand',
  'pen',
  'rect',
  'ellipse',
  'diamond',
  'arrow',
  'text',
] as const;
export type CanvasTool = (typeof CANVAS_TOOLS)[number];

const DRAWING_TOOLS = {
  operate: 'hand',
  selection: 'selection',
  hand: 'hand',
  pen: 'freedraw',
  rect: 'rectangle',
  ellipse: 'ellipse',
  diamond: 'diamond',
  arrow: 'arrow',
  text: 'text',
} as const satisfies Record<CanvasTool, string>;
export type DrawingTool = (typeof DRAWING_TOOLS)[CanvasTool];

export function drawingToolOf(tool: CanvasTool): DrawingTool {
  return DRAWING_TOOLS[tool];
}

const MARK_TYPES: Readonly<Record<string, MarkKind>> = {
  freedraw: 'pen',
  rectangle: 'rect',
  ellipse: 'ellipse',
  diamond: 'diamond',
  arrow: 'arrow',
  text: 'text',
};
const ELEMENT_TYPES = Object.fromEntries(Object.entries(MARK_TYPES).map(([type, kind]) => [kind, type])) as Record<
  MarkKind,
  string
>;

export interface View {
  scrollX: number;
  scrollY: number;
  zoom: number;
}

export const START_VIEW: View = { scrollX: 0, scrollY: 0, zoom: 1 };
const ZOOM = { min: 0.1, max: 4, perPixel: 0.01 };

type Point = readonly [number, number];

export interface SceneElement {
  readonly id: string;
  readonly type: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
  readonly isDeleted: boolean;
  readonly customData?: Readonly<Record<string, unknown>>;
  readonly points?: readonly Point[];
  readonly text?: string;
}

export type Place = Pick<FrameBox, 'x' | 'y' | 'w'>;

export interface ReadScene {
  places: Map<string, Place>;
  removed: string[];
  marks: Map<string, Mark>;
  stray: boolean;
}

export function frameRect(id: string, box: FrameBox) {
  return {
    type: 'rectangle' as const,
    id,
    x: box.x,
    y: box.y,
    width: box.w,
    height: box.h,
    opacity: 0,
    fillStyle: 'solid' as const,
    backgroundColor: '#000000',
    strokeColor: '#000000',
    roughness: 0,
    customData: { frame: id },
  };
}

export function readScene(
  elements: readonly SceneElement[],
  known: ReadonlySet<string>,
  heights: ReadonlyMap<string, number> = new Map(),
  resizing = false,
): ReadScene {
  const places = new Map<string, Place>();
  const removed: string[] = [];
  const marks = new Map<string, Mark>();
  let stray = false;
  for (const element of elements) {
    const isFrame = known.has(element.id) && element.customData?.frame === element.id;
    if (element.isDeleted) {
      if (isFrame) removed.push(element.id);
      continue;
    }
    if (!isFrame) {
      const read = markOf(element);
      if (read === 'stray' || marks.size >= MAX_MARKS) stray = true;
      else if (read !== 'unfinished') marks.set(element.id, read);
      continue;
    }
    const w = Math.min(FRAME_SIZE.maxWidth, Math.max(FRAME_SIZE.minWidth, element.width));
    const x = within(element.x);
    const y = within(element.y);
    const height = heights.get(element.id);
    const off = Math.abs(element.width - w) >= 1 || (height !== undefined && Math.abs(element.height - height) >= 1);
    if (element.angle !== 0 || x !== element.x || y !== element.y || (off && !resizing)) stray = true;
    places.set(element.id, { x, y, w });
  }
  return { places, removed, marks, stray };
}

export function isMarkElement(element: SceneElement): boolean {
  return !element.isDeleted && markOf(element) !== 'stray';
}

export function markOf(element: SceneElement): Mark | 'stray' | 'unfinished' {
  const kind = MARK_TYPES[element.type];
  if (!kind || element.customData !== undefined || element.angle !== 0 || !MARK_ID.test(element.id)) return 'stray';
  const body: MarkBody = {
    kind,
    x: within(element.x),
    y: within(element.y),
    w: sized(element.width),
    h: sized(element.height),
  };
  if (kind === 'text') {
    const text = (element.text ?? '').slice(0, MAX_MARK_TEXT);
    return text.trim() === '' ? 'unfinished' : { id: element.id, ...body, text };
  }
  if (kind === 'pen' || kind === 'arrow') {
    const points = (element.points ?? []).map(([x, y]): [number, number] => [
      within(element.x + x),
      within(element.y + y),
    ]);
    const [first] = points;
    if (!first) return 'unfinished';
    return { id: element.id, ...body, points: thinned(points.length === 1 ? [first, first] : points) };
  }
  return { id: element.id, ...body };
}

function sized(size: number): number {
  return Math.min(MAX_MARK_SIZE, Math.max(0, Math.abs(size)));
}

function thinned(points: [number, number][]): [number, number][] {
  if (points.length <= MAX_MARK_POINTS) return points;
  const step = (points.length - 1) / (MAX_MARK_POINTS - 1);
  return Array.from({ length: MAX_MARK_POINTS }, (_, index) => points[Math.round(index * step)] ?? [0, 0]);
}

export function markElement(mark: Mark) {
  const { id, kind, x, y, w, h } = mark;
  const base = { type: ELEMENT_TYPES[kind], id, x, y, width: w, height: h };
  const relative = mark.points?.map(([px, py]) => [px - x, py - y] as const);
  if (kind === 'pen') return { ...base, points: relative, simulatePressure: true, pressures: [] };
  if (kind === 'arrow') return { ...base, points: relative };
  if (kind === 'text') {
    const lines = Math.max(1, (mark.text ?? '').split('\n').length);
    const fontSize = h > 0 ? h / (lines * TEXT_LINE_HEIGHT) : DEFAULT_FONT_SIZE;
    return { ...base, text: mark.text, fontSize, fontFamily: TEXT_FONT, lineHeight: TEXT_LINE_HEIGHT };
  }
  return base;
}

const TEXT_LINE_HEIGHT = 1.25;
const DEFAULT_FONT_SIZE = 20;
const TEXT_FONT = 5;

function within(at: number): number {
  return Math.min(PLACE_LIMIT, Math.max(-PLACE_LIMIT, at));
}

export function samePlace(a: Place, b: Place): boolean {
  return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.w - b.w) < 0.5;
}

export function clampHeight(height: number): number {
  return Math.min(FRAME_SIZE.maxHeight, Math.max(FRAME_SIZE.minHeight, Math.ceil(height)));
}

export interface Wheel {
  deltaX: number;
  deltaY: number;
  ctrlKey: boolean;
  x: number;
  y: number;
}

export function wheeled(view: View, wheel: Wheel): View {
  if (!wheel.ctrlKey) {
    return {
      ...view,
      scrollX: view.scrollX - wheel.deltaX / view.zoom,
      scrollY: view.scrollY - wheel.deltaY / view.zoom,
    };
  }
  const zoom = Math.min(ZOOM.max, Math.max(ZOOM.min, view.zoom * (1 - wheel.deltaY * ZOOM.perPixel)));
  return {
    zoom,
    scrollX: view.scrollX + wheel.x / zoom - wheel.x / view.zoom,
    scrollY: view.scrollY + wheel.y / zoom - wheel.y / view.zoom,
  };
}

export function framesTransform(view: View): string {
  return `scale(${view.zoom}) translate(${view.scrollX}px, ${view.scrollY}px)`;
}

export const SAVE_AFTER_MS = 400;
export const RETRY_AFTER_MS = 2_000;

export class Saves<T> {
  readonly #send: (id: string, value: T | null) => Promise<void>;
  readonly #same: (a: T, b: T) => boolean;
  readonly #pending = new Map<string, T | null>();
  readonly #saved = new Map<string, T>();
  readonly #sending = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #closed = false;

  constructor(send: (id: string, value: T | null) => Promise<void>, same: (a: T, b: T) => boolean) {
    this.#send = send;
    this.#same = same;
  }

  put(id: string, value: T | null): void {
    this.#pending.set(id, value);
    this.#later(SAVE_AFTER_MS);
  }

  stored(entries: readonly (readonly [string, T])[]): Map<string, T> {
    const ids = new Set(entries.map(([id]) => id));
    for (const id of this.#pending.keys()) if (!ids.has(id)) this.#pending.delete(id);
    this.#saved.clear();
    for (const [id, value] of entries) this.#saved.set(id, value);
    return new Map(entries.map(([id, value]) => [id, this.#pending.get(id) ?? value]));
  }

  settle(): void {
    this.#later(0);
  }

  flush(): void {
    this.#stop();
    for (const [id, value] of this.#pending) {
      if (this.#sending.has(id)) continue;
      const before = this.#saved.get(id);
      if (value === null ? before === undefined : before !== undefined && this.#same(before, value)) {
        this.#pending.delete(id);
        continue;
      }
      this.#sending.add(id);
      this.#send(id, value).then(
        () => {
          this.#sending.delete(id);
          if (value === null) this.#saved.delete(id);
          else this.#saved.set(id, value);
          if (this.#pending.get(id) === value) this.#pending.delete(id);
          else if (this.#pending.has(id)) this.#later(0);
        },
        () => {
          this.#sending.delete(id);
          if (!this.#closed && this.#timer === null) this.#later(RETRY_AFTER_MS);
        },
      );
    }
  }

  close(): void {
    this.#closed = true;
    this.flush();
  }

  #later(ms: number): void {
    this.#stop();
    this.#timer = setTimeout(() => this.flush(), ms);
  }

  #stop(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }
}

export function sameBox(a: FrameBox, b: FrameBox): boolean {
  return samePlace(a, b) && Math.abs(a.h - b.h) < 0.5;
}

export interface ShownFrame {
  frame: string;
  left: number;
  top: number;
  width: number;
  height: number;
  innerWidth: number;
  innerHeight: number;
}

export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function frameAtPoint(
  shown: readonly ShownFrame[],
  x: number,
  y: number,
  visible: Bounds,
): { frame: string; x: number; y: number } | null {
  if (x < visible.left || y < visible.top || x >= visible.right || y >= visible.bottom) return null;
  for (const it of [...shown].reverse()) {
    if (it.width <= 0 || it.height <= 0) continue;
    if (x < it.left || y < it.top || x >= it.left + it.width || y >= it.top + it.height) continue;
    return {
      frame: it.frame,
      x: ((x - it.left) * it.innerWidth) / it.width,
      y: ((y - it.top) * it.innerHeight) / it.height,
    };
  }
  return null;
}
