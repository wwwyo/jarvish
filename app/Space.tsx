import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect, useMemo, useRef, useState } from 'react';

import { spaceParts, spaceTitle } from './conversation.ts';
import { useMessages } from './i18n/index.ts';
import { isLive, spaceOfLabel } from './space-window.ts';
import { useConversation } from './use-conversation.ts';
import { SPACE_WIDTH, useFit } from './use-fit.ts';
import { VisualBridge } from './visual-bridge.ts';
import { frameWorks } from './visual-frame.ts';
import { Visual } from './Visual.tsx';
import { WaveLoading } from './WaveLoading.tsx';
import { closeSpace, type WrapperClient } from './wrapper.ts';

const WAIT_MS = 3_000;

const SPACE = spaceOfLabel(getCurrentWindow().label) ?? '';

export function Space() {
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
        (event.type === 'visual-closed' || event.type === 'space-closed' || event.type === 'moved') &&
        isLive(event)
      ) {
        emptiedLive.current = true;
      }
    },
    onLive: (event, it) => void bridgeFor(it).handle(event),
  });
  const bridge = useMemo(() => (client ? bridgeFor(client) : null), [client]);
  const parts = spaceParts(state, SPACE);
  shown.current = new Set(parts.map(({ part }) => part.visualId));
  const works = useMemo(() => frameWorks(state.works), [state.works]);
  const title = spaceTitle(parts) ?? t.spaceTitle;
  const bottom = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLElement>(null);
  useFit(content, SPACE_WIDTH);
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
      .closeSpace(SPACE)
      .catch(() => undefined)
      .finally(() => void closeSpace(SPACE).catch(() => undefined));
  }, [parts.length, client]);

  const send = (text: string) => {
    void client
      ?.send(text, crypto.randomUUID(), { looking: { space: SPACE || null, card: null } })
      .catch(() => undefined);
  };

  return (
    <main ref={content} className="space">
      <div className="space-drag" data-tauri-drag-region aria-hidden />
      {parts.length === 0 && !waited && !hadParts.current ? (
        <WaveLoading label={t.loading} />
      ) : parts.length === 0 ? (
        <p className="space-empty">{t.spaceEmpty}</p>
      ) : (
        parts.map(({ key, part }) => (
          <Visual
            key={key}
            visualId={part.visualId}
            title={part.title}
            html={part.html}
            bridge={bridge}
            works={works}
            onSay={send}
          />
        ))
      )}
      <div ref={bottom} aria-hidden />
    </main>
  );
}
