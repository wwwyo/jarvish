import { getCurrentWindow } from '@tauri-apps/api/window';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { EVENTS } from '../src/desktop.ts';
import { pointedParts } from '../src/pointed.ts';
import { frameAtPoint, type ShownFrame } from './canvas.ts';
import { FrameBridge } from './frame-bridge.ts';
import { iframeWorks } from './frame-iframe.ts';
import { useMessages } from './i18n/index.ts';
import { spaceOfLabel } from './space-window.ts';
import { type Focus, SpaceCanvas } from './SpaceCanvas.tsx';
import { type ShownSpace, shownSpace } from './spaces.ts';
import { useConversation } from './use-conversation.ts';
import { SPACE_HEIGHT, SPACE_WIDTH } from './use-fit.ts';
import { WaveLoading } from './WaveLoading.tsx';
import { answerPoint, closeSpace, fitBeside, type WrapperClient } from './wrapper.ts';

const SPACE = spaceOfLabel(getCurrentWindow().label) ?? '';

type Loaded = { state: 'loading' } | { state: 'shown'; space: ShownSpace } | { state: 'gone' };

export function Space() {
  const t = useMessages();
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const [focus, setFocus] = useState<Focus | null>(null);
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
      if (event.type === 'space-changed' && event.space === SPACE) {
        const frame = event.frame;
        if (frame) setFocus((before) => ({ frame, seq: (before?.seq ?? 0) + 1 }));
        load(it);
      } else if (event.type === 'frame-call') void bridgeFor(it).handle(event);
    },
  });

  useEffect(() => {
    if (client) load(client);
  }, [client, load]);

  const bridge = useMemo(() => (client ? bridgeFor(client) : null), [client]);
  const frames = loaded.state === 'shown' ? loaded.space.frames : [];
  const marks = loaded.state === 'shown' ? loaded.space.marks : null;
  const works = useMemo(() => iframeWorks(state.works), [state.works]);
  const title = (loaded.state === 'shown' ? loaded.space.title : null) ?? t.spaceTitle;

  useEffect(() => {
    if (!bridge) return;
    const unlisten = getCurrentWindow().listen<{ ask: number; x: number; y: number }>(
      EVENTS.spacePoint,
      ({ payload: { ask, x, y } }) => {
        const canvas = document.querySelector('.space-canvas')?.getBoundingClientRect();
        const found = canvas ? frameAtPoint(shownFrames(), x, y, canvas) : null;
        const answering = found
          ? bridge.at(found.frame, { x: found.x, y: found.y }).then((parts) => ({
              frame: found.frame,
              parts: pointedParts(parts),
            }))
          : Promise.resolve(null);
        void answering.then((answer) => answerPoint(ask, answer)).catch(() => undefined);
      },
    );
    return () => {
      void unlisten.then((stop) => stop()).catch(() => undefined);
    };
  }, [bridge]);

  useEffect(() => {
    void fitBeside(SPACE_WIDTH, SPACE_HEIGHT).catch(() => undefined);
  }, []);

  useEffect(() => {
    document.title = title;
    void getCurrentWindow()
      .setTitle(title)
      .catch(() => undefined);
  }, [title]);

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
      ?.send(text, crypto.randomUUID(), {
        looking: { space: SPACE || null, card: null, pointed: null, otherApp: false },
      })
      .catch(() => undefined);
  };

  return (
    <main className="space">
      <div className="space-drag" data-tauri-drag-region aria-hidden />
      {loaded.state === 'loading' ? (
        <WaveLoading label={t.loading} />
      ) : frames.length === 0 ? (
        <p className="space-empty">{t.spaceEmpty}</p>
      ) : (
        <SpaceCanvas
          space={SPACE}
          frames={frames}
          marks={marks}
          focus={focus}
          client={client}
          bridge={bridge}
          works={works}
          onSay={send}
        />
      )}
    </main>
  );
}

function shownFrames(): ShownFrame[] {
  return [...document.querySelectorAll<HTMLElement>('.space-canvas-frame[data-frame]')].flatMap((box) => {
    const iframe = box.querySelector('iframe');
    const frame = box.dataset.frame;
    if (!iframe || !frame) return [];
    const { left, top, width, height } = iframe.getBoundingClientRect();
    return [{ frame, left, top, width, height, innerWidth: iframe.clientWidth, innerHeight: iframe.clientHeight }];
  });
}
