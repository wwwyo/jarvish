import { FRAME } from '@meow/shared/desktop.ts';
import { convertFileSrc } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';

import type { FrameFetcher } from './frame-bridge.ts';
import { iframeDocument, loadRuntime } from './frame-document.ts';
import { fetchInIframe, IFRAME, saidInIframe } from './frame-iframe.ts';

const MAX_FETCHING = 8;
const FIRST_HEIGHT = 120;
const MAX_HEIGHT = 20_000;

interface Props {
  frameId: string;
  title: string;
  html: string;
  fetch: FrameFetcher | null;
  onSay: (text: string) => void;
}

export function Frame({ frameId, title, html, fetch, onSay }: Props) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const latest = useRef({ onSay });
  latest.current = { onSay };
  const [doc, setDoc] = useState<string | null>(null);
  const [height, setHeight] = useState<number>(FIRST_HEIGHT);

  useEffect(() => {
    let live = true;
    loadRuntime()
      .then(({ js }) => live && setDoc(iframeDocument(html, js)))
      .catch(() => live && setDoc(iframeDocument(html, '')));
    return () => {
      live = false;
    };
  }, [html]);

  useEffect(() => {
    if (doc === null) return;
    let fetching = 0;

    const onMessage = (event: MessageEvent) => {
      const target = iframe.current?.contentWindow;
      if (!target || event.source !== target) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return;
      // oxlint-disable-next-line jarvish/no-comments
      // The iframe is sandboxed with an opaque origin, so its messages can only be addressed to '*'.
      if (data[FRAME.readyKey] === true) target.postMessage({ [FRAME.documentKey]: doc }, '*');
      const value = data.jarvisFrameHeight;
      if (typeof value === 'number' && Number.isFinite(value)) setHeight(Math.min(MAX_HEIGHT, Math.ceil(value)));
      const asked = fetchInIframe(data);
      if (asked !== null) {
        const answer = (fetched: unknown) => target.postMessage({ [IFRAME.fetched]: fetched }, '*');
        if (!fetch) answer({ id: asked.id, error: 'This frame cannot reach Jarvis.' });
        else if (fetching >= MAX_FETCHING) answer({ id: asked.id, error: 'Too many requests at once.' });
        else {
          fetching += 1;
          void fetch(frameId, asked).then((fetched) => {
            fetching -= 1;
            iframe.current?.contentWindow?.postMessage({ [IFRAME.fetched]: fetched }, '*');
          });
        }
      }
      const said = saidInIframe(data, navigator.userActivation?.isActive === true);
      if (said !== null) latest.current.onSay(said);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [doc, frameId, fetch]);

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
          src={convertFileSrc('iframe', 'frame')}
          style={{ height }}
        />
      ) : null}
    </figure>
  );
}
