import { listen } from '@tauri-apps/api/event';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { EVENTS } from '../src/desktop.ts';
import { askStack, stillOpen } from './ask-stack.ts';
import { AskCard } from './AskCard.tsx';
import { chime } from './chime.ts';
import { useMessages } from './i18n/index.ts';
import { useConversation } from './use-conversation.ts';
import { focusAsk, hideAsk, placeAsk, releaseAsk } from './wrapper.ts';

const SETTLE_MS = 150;

export function AskWindow() {
  const t = useMessages();
  const { client, state } = useConversation();
  const asks = state.asks;
  const [shownIds, setShownIds] = useState<ReadonlySet<string>>(new Set());
  const card = useRef<HTMLElement>(null);
  const typing = useRef<string | null>(null);
  const takeKeys = (askId: string) => {
    if (typing.current === askId) return;
    typing.current = askId;
    void focusAsk().catch(() => undefined);
  };

  useEffect(() => {
    document.title = t.askLabel;
  }, [t]);

  const openKey = asks.map((ask) => ask.askId).join(' ');
  useEffect(() => {
    if (typing.current !== null && !asks.some((ask) => ask.askId === typing.current)) {
      typing.current = null;
      void releaseAsk().catch(() => undefined);
    }
    setShownIds((shown) => {
      const kept = stillOpen(shown, asks);
      return kept.size === shown.size ? shown : kept;
    });
    const waiting = asks.map((ask) => ask.askId);
    if (waiting.length === 0) return;
    const timer = setTimeout(() => {
      setShownIds((shown) => {
        const fresh = waiting.filter((id) => !shown.has(id));
        return fresh.length === 0 ? shown : new Set([...shown, ...fresh]);
      });
    }, SETTLE_MS);
    return () => clearTimeout(timer);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- openKey stands for the open ids; asks is new on every event
  }, [openKey]);

  const heard = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if ([...shownIds].some((id) => !heard.current.has(id))) chime();
    heard.current = shownIds;
  }, [shownIds]);

  const stack = askStack(asks, shownIds);

  const shown = stack.length > 0;
  useLayoutEffect(() => {
    if (!shown) {
      void hideAsk().catch(() => undefined);
      return;
    }
    const element = card.current;
    if (!element) return;
    let placed = '';
    const place = () => {
      const box = element.getBoundingClientRect();
      const key = `${Math.ceil(box.width)}x${Math.ceil(box.height)}`;
      if (key === placed) return;
      placed = key;
      void placeAsk(Math.ceil(box.width), Math.ceil(box.height)).catch(() => undefined);
    };
    const watch = new ResizeObserver(place);
    watch.observe(element);
    place();
    const moved = listen(EVENTS.displayMoved, () => {
      placed = '';
      place();
    });
    return () => {
      watch.disconnect();
      void moved.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [shown]);

  return (
    <main ref={card} className="ask-window">
      {client
        ? stack.map((ask) => (
            <AskCard
              key={ask.askId}
              ask={ask}
              onAnswer={(choice, values) => client.answer(ask.askId, choice, values)}
              onTyping={() => takeKeys(ask.askId)}
            />
          ))
        : null}
    </main>
  );
}
