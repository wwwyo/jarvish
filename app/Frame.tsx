import { convertFileSrc } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';

import { FRAME } from '../src/desktop.ts';
import { FRAME_SIZE } from '../src/ui/frame.ts';
import type { FrameMethod } from '../wrapper/events.ts';
import { clampHeight } from './canvas.ts';
import type { FrameBridge, IframeAnswer } from './frame-bridge.ts';
import { iframeDocument, loadRuntime } from './frame-document.ts';
import { errorsInIframe, fetchInIframe, IFRAME, type IframeWork, saidInIframe } from './frame-iframe.ts';

const IFRAME_URL = convertFileSrc('iframe', 'frame');
const CALL_TIMEOUT_MS = 12_000;
const MAX_CHANGES = 50;
const MAX_FETCHING = 8;

interface Props {
  frameId: string;
  title: string;
  html: string;
  bridge: FrameBridge | null;
  works: IframeWork[];
  onSay: (text: string) => void;
  onHeight: (height: number) => void;
}

export function Frame({ frameId, title, html, bridge, works, onSay, onHeight }: Props) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const latest = useRef({ works, onSay, onHeight });
  latest.current = { works, onSay, onHeight };
  const [doc, setDoc] = useState<string | null>(null);
  const [height, setHeight] = useState<number>(FRAME_SIZE.height);

  useEffect(() => {
    let live = true;
    loadRuntime()
      .then(({ js, css }) => live && setDoc(iframeDocument(html, js, css)))
      .catch(() => live && setDoc(iframeDocument(html, '', '')));
    return () => {
      live = false;
    };
  }, [html]);

  useEffect(() => {
    if (doc === null) return;
    const pending = new Map<string, (answer: IframeAnswer) => void>();
    let fetching = 0;
    let unregister: (() => void) | null = null;

    const call = (method: FrameMethod, input: unknown) =>
      new Promise<IframeAnswer>((resolve) => {
        const target = iframe.current?.contentWindow;
        if (!target) return resolve({ error: 'This frame is not drawn in its space.' });
        const id = crypto.randomUUID();
        const timer = setTimeout(() => settle({ error: 'The frame did not answer.' }), CALL_TIMEOUT_MS);
        const settle = (answer: IframeAnswer) => {
          if (!pending.delete(id)) return;
          clearTimeout(timer);
          resolve(answer);
        };
        pending.set(id, settle);
        target.postMessage({ jarvisAgentCall: { id, method, input } }, '*');
      });

    const onMessage = (event: MessageEvent) => {
      const target = iframe.current?.contentWindow;
      if (!target || event.source !== target) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return;
      // oxlint-disable-next-line jarvish/no-comments
      // The iframe is sandboxed with an opaque origin, so its messages can only be addressed to '*'.
      if (data[FRAME.readyKey] === true) {
        target.postMessage({ [FRAME.documentKey]: doc }, '*');
        target.postMessage({ [IFRAME.works]: latest.current.works }, '*');
        unregister?.();
        unregister = bridge?.register(frameId, call) ?? null;
      }
      const value = data.jarvisFrameHeight;
      if (typeof value === 'number' && Number.isFinite(value)) {
        const measured = clampHeight(value);
        setHeight(measured);
        latest.current.onHeight(measured);
      }
      const result = data.jarvisAgentResult as { id?: unknown; result?: unknown; error?: unknown } | undefined;
      if (result && typeof result === 'object' && typeof result.id === 'string') {
        pending.get(result.id)?.(
          typeof result.error === 'string' ? { error: result.error.slice(0, 1_000) } : { result: result.result },
        );
      }
      const asked = fetchInIframe(data);
      if (asked !== null) {
        const answer = (fetched: unknown) => target.postMessage({ [IFRAME.fetched]: fetched }, '*');
        if (!bridge) answer({ id: asked.id, error: 'This frame cannot reach Jarvis.' });
        else if (fetching >= MAX_FETCHING) answer({ id: asked.id, error: 'Too many requests at once.' });
        else {
          fetching += 1;
          void bridge.fetch(frameId, asked).then((fetched) => {
            fetching -= 1;
            iframe.current?.contentWindow?.postMessage({ [IFRAME.fetched]: fetched }, '*');
          });
        }
      }
      const said = saidInIframe(data, navigator.userActivation?.isActive === true);
      if (said !== null) latest.current.onSay(said);
      const errors = errorsInIframe(data);
      if (errors !== null) bridge?.errors(frameId, errors);
      const changes = data.jarvisAgentChanges;
      if (Array.isArray(changes) && changes.length > 0) bridge?.changes(frameId, changes.slice(-MAX_CHANGES));
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      unregister?.();
      // oxlint-disable-next-line unicorn/no-useless-spread -- Each one removes itself from the map while settling.
      for (const settle of [...pending.values()]) settle({ error: 'This frame was redrawn or removed.' });
    };
  }, [doc, frameId, bridge]);

  useEffect(() => {
    iframe.current?.contentWindow?.postMessage({ [IFRAME.works]: works }, '*');
  }, [works]);

  return (
    <figure className="frame">
      {/* oxlint-disable-next-line jarvish/no-comments */}
      {/* The web view grants the microphone and camera to any page that asks, so the iframe is told plainly it has
          neither. */}
      {doc ? (
        <iframe
          key={doc}
          ref={iframe}
          title={title}
          sandbox="allow-scripts"
          allow="microphone 'none'; camera 'none'; display-capture 'none'"
          src={IFRAME_URL}
          style={{ height }}
        />
      ) : null}
    </figure>
  );
}
