import { getCurrentWindow } from '@tauri-apps/api/window';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { FrameBridge } from './frame-bridge.ts';
import { iframeWorks } from './frame-iframe.ts';
import { Frame } from './Frame.tsx';
import { useMessages } from './i18n/index.ts';
import { spaceOfLabel } from './space-window.ts';
import { type ShownSpace, shownSpace } from './spaces.ts';
import { useConversation } from './use-conversation.ts';
import { SPACE_WIDTH, useFit } from './use-fit.ts';
import { WaveLoading } from './WaveLoading.tsx';
import { closeSpace, type WrapperClient } from './wrapper.ts';

const SPACE = spaceOfLabel(getCurrentWindow().label) ?? '';

type Loaded = { state: 'loading' } | { state: 'shown'; space: ShownSpace } | { state: 'gone' };

export function Space() {
  const t = useMessages();
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const hadFrames = useRef(false);
  const latest = useRef(0);
  const bridges = useRef(new WeakMap<WrapperClient, FrameBridge>());
  const bridgeFor = (client: WrapperClient) => {
    let bridge = bridges.current.get(client);
    if (!bridge) {
      bridge = new FrameBridge(client, SPACE);
      bridges.current.set(client, bridge);
    }
    return bridge;
  };

  const load = useCallback((client: WrapperClient) => {
    const request = ++latest.current;
    void client
      .space(SPACE)
      .then((read) => {
        if (request !== latest.current) return;
        const space = shownSpace(read);
        if (space === null) {
          setLoaded({ state: 'gone' });
          return;
        }
        setLoaded({ state: 'shown', space });
        for (const call of space.calls) void bridgeFor(client).handle(call);
      })
      .catch(() => undefined);
  }, []);

  const { client, state } = useConversation({
    onLive: (event, it) => {
      if (event.type === 'space-changed' && event.space === SPACE) load(it);
      else if (event.type === 'frame-call') void bridgeFor(it).handle(event);
    },
  });

  useEffect(() => {
    if (client) load(client);
  }, [client, load]);

  const bridge = useMemo(() => (client ? bridgeFor(client) : null), [client]);
  const frames = loaded.state === 'shown' ? loaded.space.frames : [];
  const works = useMemo(() => iframeWorks(state.works), [state.works]);
  const title = (loaded.state === 'shown' ? loaded.space.title : null) ?? t.spaceTitle;
  const bottom = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLElement>(null);
  useFit(content, SPACE_WIDTH);

  useEffect(() => {
    document.title = title;
    void getCurrentWindow()
      .setTitle(title)
      .catch(() => undefined);
  }, [title]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [frames.length]);

  useEffect(() => {
    if (frames.length > 0) {
      hadFrames.current = true;
      return;
    }
    if (loaded.state === 'gone' || (loaded.state === 'shown' && hadFrames.current)) {
      void closeSpace(SPACE).catch(() => undefined);
    }
  }, [frames.length, loaded.state]);

  const send = (text: string) => {
    void client
      ?.send(text, crypto.randomUUID(), { looking: { space: SPACE || null, card: null } })
      .catch(() => undefined);
  };

  return (
    <main ref={content} className="space">
      <div className="space-drag" data-tauri-drag-region aria-hidden />
      {loaded.state === 'loading' ? (
        <WaveLoading label={t.loading} />
      ) : frames.length === 0 ? (
        <p className="space-empty">{t.spaceEmpty}</p>
      ) : (
        frames.map((frame) => (
          <Frame
            key={frame.id}
            frameId={frame.id}
            title={frame.title}
            html={frame.html}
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
