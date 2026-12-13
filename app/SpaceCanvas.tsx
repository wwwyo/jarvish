import '@excalidraw/excalidraw/index.css';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from '@ui-sdk/react/segmented-control';
import {
  ArrowUpRight,
  Circle,
  Diamond,
  Hand,
  MousePointer2,
  MousePointerClick,
  Pencil,
  Square,
  Type,
} from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type WheelEvent } from 'react';

import type { FrameBox } from '../src/ui/frame.ts';
import { type Mark, MAX_MARKS, sameMark } from '../src/ui/mark.ts';
import {
  CANVAS_TOOLS,
  type CanvasTool,
  drawingToolOf,
  frameRect,
  framesTransform,
  isMarkElement,
  markElement,
  type Place,
  readScene,
  sameBox,
  samePlace,
  Saves,
  type SceneElement,
  START_VIEW,
  type View,
  wheeled,
} from './canvas.ts';
import type { FrameBridge } from './frame-bridge.ts';
import type { IframeWork } from './frame-iframe.ts';
import { Frame } from './Frame.tsx';
import { useMessages } from './i18n/index.ts';
import type { ShownFrame } from './spaces.ts';
import type { WrapperClient } from './wrapper.ts';

const library = () => import('@excalidraw/excalidraw');
const Excalidraw = lazy(() => library().then((it) => ({ default: it.Excalidraw })));
const TOOL_ICONS = {
  operate: MousePointerClick,
  selection: MousePointer2,
  hand: Hand,
  pen: Pencil,
  rect: Square,
  ellipse: Circle,
  diamond: Diamond,
  arrow: ArrowUpRight,
  text: Type,
} as const;

const UI_OPTIONS = {
  canvasActions: {
    changeViewBackgroundColor: false,
    clearCanvas: false,
    export: false,
    loadScene: false,
    saveToActiveFile: false,
    saveAsImage: false,
    toggleTheme: null,
  },
  tools: { image: false },
} as const;

const INITIAL_DATA = { appState: { viewBackgroundColor: 'transparent' } };

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}
window.EXCALIDRAW_ASSET_PATH = '/';

export interface Focus {
  frame: string;
  seq: number;
}

interface Props {
  space: string;
  frames: readonly ShownFrame[];
  marks: readonly Mark[] | null;
  focus: Focus | null;
  client: WrapperClient | null;
  bridge: FrameBridge | null;
  works: IframeWork[];
  onSay: (text: string) => void;
}

export function SpaceCanvas({ space, frames, marks, focus, client, bridge, works, onSay }: Props) {
  const t = useMessages();
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [tool, setTool] = useState<CanvasTool>('operate');
  const [view, setView] = useState<View>(START_VIEW);
  const [places, setPlaces] = useState<ReadonlyMap<string, Place>>(new Map());
  const placesNow = useRef<ReadonlyMap<string, Place>>(places);
  const heights = useRef(new Map<string, number>());
  const removing = useRef(new Set<string>());
  const focused = useRef(-1);
  const storedFrames = useRef<readonly ShownFrame[] | null>(null);
  const latest = useRef({ client, space, tool, frames, marks });
  latest.current = { client, space, tool, frames, marks };
  const [placements] = useState(
    () =>
      new Saves<FrameBox>((id, box) => {
        const { client: it, space: at } = latest.current;
        if (box === null) return Promise.resolve();
        return it ? it.placeFrame(at, id, box) : Promise.reject(new Error('no wrapper'));
      }, sameBox),
  );
  const [markSaves] = useState(
    () =>
      new Saves<Mark>((id, mark) => {
        const { client: it, space: at } = latest.current;
        if (!it) return Promise.reject(new Error('no wrapper'));
        return mark === null ? it.removeMark(at, id) : it.keepMark(at, mark);
      }, sameMark),
  );
  const marksNow = useRef<ReadonlyMap<string, Mark> | null>(null);

  const known = useMemo(() => new Set(frames.map((frame) => frame.id)), [frames]);

  const boxOf = (frame: ShownFrame): FrameBox => {
    const place = places.get(frame.id) ?? frame.box;
    return { x: place.x, y: place.y, w: place.w, h: heights.current.get(frame.id) ?? frame.box.h };
  };

  const placeSoon = useCallback(
    (id: string, place: Place) => {
      const frame = latest.current.frames.find((each) => each.id === id);
      if (frame) placements.put(id, { ...place, h: heights.current.get(id) ?? frame.box.h });
    },
    [placements],
  );

  const drawScene = useCallback(
    async (placed: ReadonlyMap<string, Place>, focusOn: string | null = null) => {
      if (!api) return;
      const it = await library();
      const frameElements = it.convertToExcalidrawElements(
        latest.current.frames.map((frame) => {
          const place = placed.get(frame.id) ?? frame.box;
          return frameRect(frame.id, { ...place, h: heights.current.get(frame.id) ?? frame.box.h });
        }),
        { regenerateIds: false },
      );
      const stored = latest.current.marks;
      let markElements: readonly SceneElement[];
      if (marksNow.current === null && stored !== null) {
        marksNow.current = markSaves.stored(stored.map((mark) => [mark.id, mark]));
        markElements = it.restoreElements(stored.map(markElement) as never, null);
      } else {
        markElements = api
          .getSceneElements()
          .map((element) => (element.angle === 0 ? element : it.newElementWith(element, { angle: 0 as never })))
          .filter(isMarkElement)
          .slice(0, MAX_MARKS);
      }
      const elements = [...frameElements, ...markElements] as typeof frameElements;
      api.updateScene({ elements, captureUpdate: it.CaptureUpdateAction.NEVER });
      const shown = focusOn === null ? undefined : elements.find((element) => element.id === focusOn);
      if (shown) api.scrollToContent(shown, { animate: focused.current > 0 });
      return shown !== undefined;
    },
    [api, markSaves],
  );

  useEffect(() => {
    if (storedFrames.current !== frames) {
      storedFrames.current = frames;
      placesNow.current = placements.stored(frames.map((frame) => [frame.id, frame.box]));
      setPlaces(placesNow.current);
    }
    const fresh = focus !== null && focus.seq !== focused.current;
    const target = fresh ? focus.frame : focused.current < 0 ? (frames.at(-1)?.id ?? null) : null;
    void drawScene(placesNow.current, target).then((shown) => {
      if (shown) focused.current = focus?.seq ?? 0;
    });
  }, [frames, focus, drawScene, placements]);

  useEffect(() => {
    api?.setActiveTool({ type: drawingToolOf(tool), locked: true });
  }, [api, tool]);

  useEffect(() => {
    const close = () => {
      placements.close();
      markSaves.close();
    };
    window.addEventListener('pagehide', close);
    return () => {
      window.removeEventListener('pagehide', close);
      close();
    };
  }, [placements, markSaves]);

  const onChange = useCallback(
    (elements: readonly SceneElement[], appState: AppState) => {
      const allowed = drawingToolOf(latest.current.tool);
      if (appState.activeTool.type !== allowed && appState.editingTextElement === null) {
        api?.setActiveTool({ type: allowed, locked: true });
      }
      const read = readScene(elements, known, heights.current, appState.resizingElement !== null);
      const keptMarks = marksNow.current;
      if (keptMarks !== null) {
        for (const [id, mark] of read.marks) {
          const was = keptMarks.get(id);
          if (!was || !sameMark(was, mark)) markSaves.put(id, mark);
        }
        for (const id of keptMarks.keys()) if (!read.marks.has(id)) markSaves.put(id, null);
        marksNow.current = read.marks;
      }
      for (const id of read.removed) {
        if (removing.current.has(id)) continue;
        removing.current.add(id);
        const { client: it, space: at } = latest.current;
        void (it ? it.removeFrame(at, id) : Promise.reject(new Error('no wrapper'))).catch(() => {
          removing.current.delete(id);
          void drawScene(placesNow.current);
        });
      }
      if (read.stray) void drawScene(read.places);
      const before = placesNow.current;
      let moved = before.size !== read.places.size;
      for (const [id, place] of read.places) {
        const was = before.get(id);
        if (was && samePlace(was, place)) continue;
        moved = true;
        placeSoon(id, place);
      }
      if (!moved) return;
      placesNow.current = read.places;
      setPlaces(read.places);
    },
    [api, known, drawScene, placeSoon, markSaves],
  );

  const onScrollChange = useCallback((scrollX: number, scrollY: number, zoom: AppState['zoom']) => {
    setView({ scrollX, scrollY, zoom: zoom.value });
  }, []);

  const measured = useCallback(
    (id: string, height: number) => {
      if (heights.current.get(id) === height) return;
      heights.current.set(id, height);
      if (!api) return;
      void library().then((it) => {
        const elements = api
          .getSceneElementsIncludingDeleted()
          .map((element) => (element.id === id ? it.newElementWith(element, { height }) : element));
        api.updateScene({ elements, captureUpdate: it.CaptureUpdateAction.NEVER });
        const place = placesNow.current.get(id);
        if (place) placeSoon(id, place);
      });
    },
    [api, placeSoon],
  );

  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (tool !== 'operate' || !api) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const next = wheeled(view, {
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      ctrlKey: event.ctrlKey,
      x: event.clientX - bounds.left,
      y: event.clientY - bounds.top,
    });
    api.updateScene({
      appState: { scrollX: next.scrollX, scrollY: next.scrollY, zoom: { value: next.zoom } as AppState['zoom'] },
    });
  };

  return (
    <div className={`space-canvas space-canvas--${tool}`} onWheel={onWheel}>
      <div className="space-canvas-frames" style={{ transform: framesTransform(view) }}>
        {frames.map((frame) => {
          const box = boxOf(frame);
          return (
            <div
              key={frame.id}
              className="space-canvas-frame"
              data-frame={frame.id}
              style={{ left: box.x, top: box.y, width: box.w }}
            >
              <Frame
                frameId={frame.id}
                title={frame.title}
                html={frame.html}
                bridge={bridge}
                works={works}
                onSay={onSay}
                onHeight={(height) => measured(frame.id, height)}
              />
            </div>
          );
        })}
      </div>
      <div className="space-canvas-draw">
        <Suspense fallback={null}>
          <Excalidraw
            excalidrawAPI={setApi}
            initialData={INITIAL_DATA}
            onChange={onChange}
            onPointerUp={() => {
              placements.settle();
              markSaves.settle();
            }}
            onScrollChange={onScrollChange}
            UIOptions={UI_OPTIONS}
            handleKeyboardGlobally={false}
            autoFocus={false}
          />
        </Suspense>
      </div>
      <SegmentedControl
        className="space-canvas-tools"
        aria-label={t.canvasTools}
        value={tool}
        onValueChange={(value) => setTool(CANVAS_TOOLS.find((each) => each === value) ?? 'operate')}
      >
        <SegmentedControlIndicator />
        {CANVAS_TOOLS.map((each) => {
          const Icon = TOOL_ICONS[each];
          return (
            <SegmentedControlItem key={each} value={each} aria-label={t.canvasTool(each)} title={t.canvasTool(each)}>
              <Icon size={14} aria-hidden />
            </SegmentedControlItem>
          );
        })}
      </SegmentedControl>
    </div>
  );
}
