// The window where the UI pieces (show_ui) and visuals (show_visual) Jarvis makes show, apart from the panel,
// which keeps only the assistant and the last exchange. It is made hidden when the app starts and comes to
// the front when something new is shown; closing it only hides it, so a visual stays drawn and can still
// answer Jarvis's calls (visual_read, visual_act).
import { useEffect, useMemo, useRef } from 'react';
import { Blocks } from './Blocks.tsx';
import { shownParts } from './conversation.ts';
import { useMessages } from './i18n/index.ts';
import { useConversation } from './use-conversation.ts';
import { Visual } from './Visual.tsx';
import { VisualBridge } from './visual-bridge.ts';
import { showCanvas, type WrapperClient } from './wrapper.ts';

/** Events stored before the window opened are a replay: they never bring it forward. */
const OPENED_AT = Date.now();
const CLOCK_SLACK_MS = 2_000;

export function Canvas() {
  const t = useMessages();
  const bridges = useRef(new WeakMap<WrapperClient, VisualBridge>());
  const bridgeFor = (client: WrapperClient) => {
    let bridge = bridges.current.get(client);
    if (!bridge) {
      bridge = new VisualBridge(client);
      bridges.current.set(client, bridge);
    }
    return bridge;
  };
  const { client, state } = useConversation({
    onEvent: (event) => {
      if (event.type !== 'ui' && event.type !== 'visual') return;
      const at = event.at ? Date.parse(event.at) : Number.NaN;
      if (Number.isFinite(at) && at >= OPENED_AT - CLOCK_SLACK_MS) void showCanvas().catch(() => undefined);
    },
    onLive: (event, it) => void bridgeFor(it).handle(event),
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: one bridge per connection
  const bridge = useMemo(() => (client ? bridgeFor(client) : null), [client]);
  const parts = shownParts(state);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.title = t.canvasTitle;
  }, [t]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when something new is shown
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [parts.length]);

  const send = (text: string) => {
    void client?.send(text, crypto.randomUUID()).catch(() => undefined);
  };

  return (
    <main className="canvas">
      {parts.length === 0 ? (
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
