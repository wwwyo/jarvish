import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect, useMemo, useRef, useState } from 'react';

import { Blocks } from './Blocks.tsx';
import { windowParts, windowTitle } from './conversation.ts';
import { useMessages } from './i18n/index.ts';
import { useConversation } from './use-conversation.ts';
import { useFit, viewWidth } from './use-fit.ts';
import { isLive, windowOfLabel } from './views.ts';
import { VisualBridge } from './visual-bridge.ts';
import { Visual } from './Visual.tsx';
import { WaveLoading } from './WaveLoading.tsx';
import { closeView, type WrapperClient } from './wrapper.ts';

const WAIT_MS = 3_000;

const WINDOW = windowOfLabel(getCurrentWindow().label) ?? '';

export function Canvas() {
  const t = useMessages();
  const shown = useRef(new Set<string>());
  const emptiedLive = useRef(false);
  const bridges = useRef(new WeakMap<WrapperClient, VisualBridge>());
  const bridgeFor = (client: WrapperClient) => {
    let bridge = bridges.current.get(client);
    if (!bridge) {
      bridge = new VisualBridge(client, (visualId) => shown.current.has(visualId));
      bridges.current.set(client, bridge);
    }
    return bridge;
  };
  const { client, state } = useConversation({
    onEvent: (event) => {
      if (
        (event.type === 'visual-closed' || event.type === 'window-closed' || event.type === 'moved') &&
        isLive(event)
      ) {
        emptiedLive.current = true;
      }
    },
    onLive: (event, it) => void bridgeFor(it).handle(event),
  });
  const bridge = useMemo(() => (client ? bridgeFor(client) : null), [client]);
  const parts = windowParts(state, WINDOW);
  shown.current = new Set(parts.flatMap(({ part }) => (part.type === 'visual' ? [part.visualId] : [])));
  const title = windowTitle(parts) ?? t.canvasTitle;
  const bottom = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLElement>(null);
  useFit(content, viewWidth(parts.some(({ part }) => part.type === 'visual')));
  const hadParts = useRef(false);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!client) return;
    const timer = setTimeout(() => setWaited(true), WAIT_MS);
    return () => clearTimeout(timer);
  }, [client]);

  useEffect(() => {
    document.title = title;
    void getCurrentWindow()
      .setTitle(title)
      .catch(() => undefined);
  }, [title]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [parts.length]);

  useEffect(() => {
    if (parts.length > 0) {
      hadParts.current = true;
      return;
    }
    if (!hadParts.current || !emptiedLive.current || !client) return;
    void client
      .closeWindow(WINDOW)
      .catch(() => undefined)
      .finally(() => void closeView(WINDOW).catch(() => undefined));
  }, [parts.length, client]);

  const send = (text: string) => {
    void client?.send(text, crypto.randomUUID()).catch(() => undefined);
  };

  return (
    <main ref={content} className="canvas">
      <div className="canvas-drag" data-tauri-drag-region aria-hidden />
      {parts.length === 0 && !waited && !hadParts.current ? (
        <WaveLoading label={t.loading} />
      ) : parts.length === 0 ? (
        <p className="canvas-empty">{t.canvasEmpty}</p>
      ) : (
        parts.map(({ key, part }) =>
          part.type === 'ui' ? (
            <Blocks key={key} blocks={part.blocks} onChoose={send} works={state.works} />
          ) : (
            <Visual key={key} visualId={part.visualId} title={part.title} html={part.html} bridge={bridge} />
          ),
        )
      )}
      <div ref={bottom} aria-hidden />
    </main>
  );
}
