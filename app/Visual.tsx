// A free-form visual Jarvis wrote (show_visual), drawn in a sandboxed frame. The frame comes from the app's
// own visual: scheme (src-tauri/src/main.rs) with an opaque origin and its own policy (no fetch, connections,
// frames or forms; WebRTC turned off in the document), so it cannot reach this page, its token, the wrapper
// or the Mac, and the page's frame-src keeps it from navigating anywhere else. The page sends the visual in as one document, with React, htm and UI SDK in front.
import { convertFileSrc } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { frameDocument, loadRuntime } from './visual-document.ts';

const MIN_HEIGHT = 48;
const MAX_HEIGHT = 900;
const FRAME_URL = convertFileSrc('frame', 'visual');

export function Visual({ title, html }: { title: string; html: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [doc, setDoc] = useState<string | null>(null);
  const [height, setHeight] = useState(240);

  useEffect(() => {
    let live = true;
    loadRuntime()
      .then(({ js, css }) => live && setDoc(frameDocument(html, js, css)))
      .catch(() => live && setDoc(frameDocument(html, '', '')));
    return () => {
      live = false;
    };
  }, [html]);

  useEffect(() => {
    if (doc === null) return;
    const onMessage = (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target) return;
      const data = event.data as { jarvisVisualReady?: unknown; jarvisVisualHeight?: unknown } | null;
      // The frame is sandboxed with an opaque origin, so its messages can only be addressed to '*'.
      if (data?.jarvisVisualReady === true) target.postMessage({ jarvisVisual: doc }, '*');
      const value = data?.jarvisVisualHeight;
      if (typeof value === 'number' && Number.isFinite(value)) {
        setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(value))));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [doc]);

  return (
    <figure className="visual">
      <figcaption>{title}</figcaption>
      {doc ? <iframe ref={frame} title={title} sandbox="allow-scripts" src={FRAME_URL} style={{ height }} /> : null}
    </figure>
  );
}
