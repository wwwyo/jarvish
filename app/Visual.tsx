import { convertFileSrc } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';

import { VISUAL } from '../src/desktop.ts';
import type { VisualMethod } from '../wrapper/events.ts';
import type { FrameAnswer, VisualBridge } from './visual-bridge.ts';
import { frameDocument, loadRuntime } from './visual-document.ts';
import { errorsInFrame, fetchInFrame, FRAME, type FrameWork, saidInFrame } from './visual-frame.ts';

const MIN_HEIGHT = 48;
const MAX_HEIGHT = 20_000;
const FRAME_URL = convertFileSrc('frame', 'visual');
const CALL_TIMEOUT_MS = 12_000;
const MAX_CHANGES = 50;
const MAX_FETCHING = 8;

interface Props {
  visualId: string;
  title: string;
  html: string;
  bridge: VisualBridge | null;
  works: FrameWork[];
  onSay: (text: string) => void;
}

export function Visual({ visualId, title, html, bridge, works, onSay }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const latest = useRef({ works, onSay });
  latest.current = { works, onSay };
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
    let fetching = 0;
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
      // oxlint-disable-next-line jarvish/no-comments
      // The frame is sandboxed with an opaque origin, so its messages can only be addressed to '*'.
      if (data[VISUAL.readyKey] === true) {
        target.postMessage({ [VISUAL.documentKey]: doc }, '*');
        target.postMessage({ [FRAME.works]: latest.current.works }, '*');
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
      const asked = fetchInFrame(data);
      if (asked !== null) {
        const answer = (fetched: unknown) => target.postMessage({ [FRAME.fetched]: fetched }, '*');
        if (!bridge) answer({ id: asked.id, error: 'This visual cannot reach Jarvis.' });
        else if (fetching >= MAX_FETCHING) answer({ id: asked.id, error: 'Too many requests at once.' });
        else {
          fetching += 1;
          void bridge.fetch(visualId, asked).then((fetched) => {
            fetching -= 1;
            frame.current?.contentWindow?.postMessage({ [FRAME.fetched]: fetched }, '*');
          });
        }
      }
      const said = saidInFrame(data, navigator.userActivation?.isActive === true);
      if (said !== null) latest.current.onSay(said);
      const errors = errorsInFrame(data);
      if (errors !== null) bridge?.errors(visualId, errors);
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

  useEffect(() => {
    frame.current?.contentWindow?.postMessage({ [FRAME.works]: works }, '*');
  }, [works]);

  return (
    <figure className="visual">
      {/* oxlint-disable-next-line jarvish/no-comments */}
      {/* The web view grants the microphone and camera to any page that asks, so the frame is told plainly it has
          neither. */}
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
