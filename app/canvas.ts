import { FRAME_SIZE, type FrameBox } from '../src/ui/frame.ts';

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
    const height = heights.get(element.id);
    const off = Math.abs(element.width - w) >= 1 || (height !== undefined && Math.abs(element.height - height) >= 1);
    if (element.angle !== 0 || (off && !resizing)) stray = true;
    places.set(element.id, { x: element.x, y: element.y, w });
  }
  return { places, removed, stray };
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
