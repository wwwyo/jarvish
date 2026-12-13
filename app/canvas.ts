import { FRAME_SIZE, type FrameBox, PLACE_LIMIT } from '../src/ui/frame.ts';

export const CANVAS_TOOLS = ['operate', 'selection', 'hand'] as const;
export type CanvasTool = (typeof CANVAS_TOOLS)[number];

export function drawingToolOf(tool: CanvasTool): 'selection' | 'hand' {
  return tool === 'selection' ? 'selection' : 'hand';
}

export interface View {
  scrollX: number;
  scrollY: number;
  zoom: number;
}

export const START_VIEW: View = { scrollX: 0, scrollY: 0, zoom: 1 };
const ZOOM = { min: 0.1, max: 4, perPixel: 0.01 };

export interface SceneElement {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
  readonly isDeleted: boolean;
  readonly customData?: Readonly<Record<string, unknown>>;
}

export type Place = Pick<FrameBox, 'x' | 'y' | 'w'>;

export interface ReadScene {
  places: Map<string, Place>;
  removed: string[];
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
  let stray = false;
  for (const element of elements) {
    const isFrame = known.has(element.id) && element.customData?.frame === element.id;
    if (element.isDeleted) {
      if (isFrame) removed.push(element.id);
      continue;
    }
    if (!isFrame) {
      stray = true;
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
  return { places, removed, stray };
}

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

type Placed = { readonly id: string; readonly box: FrameBox };

export class Placements {
  readonly #send: (id: string, box: FrameBox) => Promise<void>;
  readonly #pending = new Map<string, FrameBox>();
  readonly #saved = new Map<string, FrameBox>();
  readonly #sending = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #closed = false;

  constructor(send: (id: string, box: FrameBox) => Promise<void>) {
    this.#send = send;
  }

  put(id: string, box: FrameBox): void {
    this.#pending.set(id, box);
    this.#later(SAVE_AFTER_MS);
  }

  stored(frames: readonly Placed[]): Map<string, FrameBox> {
    const ids = new Set(frames.map((frame) => frame.id));
    for (const id of this.#pending.keys()) if (!ids.has(id)) this.#pending.delete(id);
    this.#saved.clear();
    for (const frame of frames) this.#saved.set(frame.id, frame.box);
    return new Map(frames.map((frame) => [frame.id, this.#pending.get(frame.id) ?? frame.box]));
  }

  settle(): void {
    this.#later(0);
  }

  flush(): void {
    this.#stop();
    for (const [id, box] of this.#pending) {
      if (this.#sending.has(id)) continue;
      const before = this.#saved.get(id);
      if (before && sameBox(before, box)) {
        this.#pending.delete(id);
        continue;
      }
      this.#sending.add(id);
      this.#send(id, box).then(
        () => {
          this.#sending.delete(id);
          this.#saved.set(id, box);
          if (this.#pending.get(id) === box) this.#pending.delete(id);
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

function sameBox(a: FrameBox, b: FrameBox): boolean {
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
