// A free-form visual Jarvis wrote (show_visual), drawn in a sandboxed frame. The frame comes from the app's
// own visual: scheme (src-tauri/src/main.rs) with an opaque origin and its own policy (no fetch, connections,
// frames or forms; WebRTC turned off in the document), so it cannot reach this page, its token, the wrapper
// or the Mac, and the page's frame-src keeps it from navigating anywhere else. The page sends the visual in as
// one document, with React, htm, UI SDK and UI SDK's agent in front. Jarvis's calls to that agent and the
// owner's changes pass through here (visual-bridge.ts); what the frame says is the visual's own code, so it is
// checked for shape and passed on as data.
import { convertFileSrc } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';

import type { VisualMethod } from '../wrapper/events.ts';
import type { FrameAnswer, VisualBridge } from './visual-bridge.ts';
import { frameDocument, loadRuntime } from './visual-document.ts';

const MIN_HEIGHT = 48;
const MAX_HEIGHT = 900;
const FRAME_URL = convertFileSrc('frame', 'visual');
const CALL_TIMEOUT_MS = 12_000;
const MAX_CHANGES = 50;

interface Props {
  visualId: string;
  title: string;
  html: string;
  bridge: VisualBridge | null;
}

export function Visual({ visualId, title, html, bridge }: Props) {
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
    const pending = new Map<string, (answer: FrameAnswer) => void>();
    let unregister: (() => void) | null = null;

    const call = (method: VisualMethod, input: unknown) =>
      new Promise<FrameAnswer>((resolve) => {
        const target = frame.current?.contentWindow;
        if (!target) return resolve({ error: 'この図はパネルに描かれていません。' });
        const id = crypto.randomUUID();
        const timer = setTimeout(() => settle({ error: '図が答えませんでした。' }), CALL_TIMEOUT_MS);
        const settle = (answer: FrameAnswer) => {
          if (!pending.delete(id)) return;
          clearTimeout(timer);
          resolve(answer);
        };
        pending.set(id, settle);
        target.postMessage({ jarvisAgentCall: { id, method, input } }, '*');
      });

    const onMessage = (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return;
      // The frame is sandboxed with an opaque origin, so its messages can only be addressed to '*'.
      if (data.jarvisVisualReady === true) {
        target.postMessage({ jarvisVisual: doc }, '*');
        unregister?.();
        unregister = bridge?.register(visualId, call) ?? null;
      }
      const value = data.jarvisVisualHeight;
      if (typeof value === 'number' && Number.isFinite(value)) {
        setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(value))));
      }
      const result = data.jarvisAgentResult as { id?: unknown; result?: unknown; error?: unknown } | undefined;
      if (result && typeof result === 'object' && typeof result.id === 'string') {
        pending.get(result.id)?.(
          typeof result.error === 'string' ? { error: result.error.slice(0, 1_000) } : { result: result.result },
        );
      }
      const changes = data.jarvisAgentChanges;
      if (Array.isArray(changes) && changes.length > 0) bridge?.changes(visualId, changes.slice(-MAX_CHANGES));
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      unregister?.();
      // oxlint-disable-next-line unicorn/no-useless-spread -- Each one removes itself from the map while settling.
      for (const settle of [...pending.values()]) settle({ error: 'この図は描き直されたか、閉じられました。' });
    };
  }, [doc, visualId, bridge]);

  return (
    <figure className="visual">
      <figcaption>{title}</figcaption>
      {/* A new document needs a new frame: the frame's loader takes one document only. The web view grants the
          microphone and camera to any page that asks, so the frame is told plainly it has neither. */}
      {doc ? (
        <iframe
          key={doc}
          ref={frame}
          title={title}
          sandbox="allow-scripts"
          allow="microphone 'none'; camera 'none'; display-capture 'none'"
          src={FRAME_URL}
          style={{ height }}
        />
      ) : null}
    </figure>
  );
}
