import { FRAME } from '@navie/shared/desktop.ts';
import { convertFileSrc } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';

import { iframeDocument, loadRuntime } from './frame-document.ts';
import { saidInIframe } from './frame-iframe.ts';

const FIRST_HEIGHT = 120;
const MAX_HEIGHT = 20_000;

interface Props {
  title: string;
  html: string;
  onSay: (text: string) => void;
}

export function Frame({ title, html, onSay }: Props) {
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
    const onMessage = (event: MessageEvent) => {
      const target = iframe.current?.contentWindow;
      if (!target || event.source !== target) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return;
      // oxlint-disable-next-line jarvish/no-comments
      // The iframe is sandboxed with an opaque origin, so its messages can only be addressed to '*'.
      if (data[FRAME.readyKey] === true) target.postMessage({ [FRAME.documentKey]: doc }, '*');
      const value = data.navieFrameHeight;
      if (typeof value === 'number' && Number.isFinite(value)) setHeight(Math.min(MAX_HEIGHT, Math.ceil(value)));
      const said = saidInIframe(data, navigator.userActivation?.isActive === true);
      if (said !== null) latest.current.onSay(said);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [doc]);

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
