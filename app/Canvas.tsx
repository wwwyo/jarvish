// A subject's window: the UI pieces (show_ui) and visuals (show_visual) Jarvis shows under one window name, apart
// from the panel, which keeps only the assistant and the last exchange. There is one such window per subject, as
// many as are open (src-tauri/src/main.rs makes them, labelled `view-<name>`); this page shows only what belongs
// to its own. Closing the window lets what showed in it go (the app tells the wrapper); a window left with nothing
// in it, because Jarvis took its last visual away or moved everything out, closes itself. The window is moved by the
// strip along its top, as a title bar; where it is put stays while it is open (src-tauri/src/views.rs). The window
// is shown the moment it is asked for, and the wave fills it until what it shows has come.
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

/** How long after connecting the wave waits for what the window shows before it says nothing is here. */
const WAIT_MS = 3_000;

/** This window's subject, from its label. */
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
  // One bridge per connection.
  const bridge = useMemo(() => (client ? bridgeFor(client) : null), [client]);
  const parts = windowParts(state, WINDOW);
  shown.current = new Set(parts.flatMap(({ part }) => (part.type === 'visual' ? [part.visualId] : [])));
  const title = windowTitle(parts) ?? t.canvasTitle;
  const bottom = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLElement>(null);
  // The window takes the size of what it shows: wide enough for a visual, narrow for UI pieces alone.
  useFit(content, viewWidth(parts.some(({ part }) => part.type === 'visual')));
  const hadParts = useRef(false);
  // The window opens before what it shows comes back from the conversation's record: the wave fills it till then.
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!client) return;
    const timer = setTimeout(() => setWaited(true), WAIT_MS);
    return () => clearTimeout(timer);
  }, [client]);

  // The title bar names the subject: its newest visual's title.
  useEffect(() => {
    document.title = title;
    void getCurrentWindow()
      .setTitle(title)
      .catch(() => undefined);
  }, [title]);

  // Scroll when something new is shown.
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [parts.length]);

  // Jarvis took away the last thing here: the window goes too, and the wrapper hears it is closed.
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
      {/* The strip under the window's buttons moves the window; it stays at the top while what is below scrolls. */}
      <div className="canvas-drag" data-tauri-drag-region aria-hidden />
      {parts.length === 0 && !waited && !hadParts.current ? (
        <WaveLoading label={t.loading} />
      ) : parts.length === 0 ? (
        <p className="canvas-empty">{t.canvasEmpty}</p>
      ) : (
        parts.map(({ key, part }) =>
          part.type === 'ui' ? (
            <Blocks key={key} blocks={part.blocks} onChoose={send} />
          ) : (
            <Visual key={key} visualId={part.visualId} title={part.title} html={part.html} bridge={bridge} />
          ),
        )
      )}
      <div ref={bottom} aria-hidden />
    </main>
  );
}
