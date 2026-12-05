// The window for what Jarvis needs the owner to answer: a permission or Claude's own question. It shows apart from
// the notch, at the screen's top right under the menu bar, where macOS shows its own banners, so a question never
// hides in the conversation and never moves it (src-tauri/src/main.rs, place_ask). Every question still open shows,
// one card each, stacked with the newest on top (ask-stack.ts), so a second question never hides the first. Each
// comes in with a short tone (chime.ts) and goes once it is answered, by a click on its card or by the owner's words
// (which answer the top one), which the panel hears. It reads the same conversation as the panel and answers through
// it; it never takes the focus from the owner's app, but for a form the owner starts filling in, and then gives it
// back once that form is answered.
import { listen } from '@tauri-apps/api/event';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { askStack, stillOpen } from './ask-stack.ts';
import { AskCard } from './AskCard.tsx';
import { chime } from './chime.ts';
import { useMessages } from './i18n/index.ts';
import { useConversation } from './use-conversation.ts';
import { focusAsk, hideAsk, placeAsk, releaseAsk } from './wrapper.ts';

/**
 * How long a question stays open before it shows: the conversation is replayed from its start when the window
 * connects, and questions answered long ago open and close in that time without being shown or heard.
 */
const SETTLE_MS = 150;

export function AskWindow() {
  const t = useMessages();
  const { client, state } = useConversation();
  const asks = state.asks;
  // The questions that have stayed open long enough to be shown.
  const [shownIds, setShownIds] = useState<ReadonlySet<string>>(new Set());
  const card = useRef<HTMLElement>(null);
  // The form the window took the keys for, to give them back once it is answered.
  const typing = useRef<string | null>(null);
  const takeKeys = (askId: string) => {
    if (typing.current === askId) return;
    typing.current = askId;
    void focusAsk().catch(() => undefined);
  };

  useEffect(() => {
    document.title = t.askLabel;
  }, [t]);

  // A closed question leaves the stack at once; one still open joins it once it has settled.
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

  // A new question comes in with the tone, once however many came together; one closing makes none.
  const heard = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if ([...shownIds].some((id) => !heard.current.has(id))) chime();
    heard.current = shownIds;
  }, [shownIds]);

  const stack = askStack(asks, shownIds);

  // The window takes the stack's size and shows; with no question it hides.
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
    // The owner turned to another display (src-tauri/src/notch.rs, follow_display): the window goes there.
    const moved = listen('display-moved', () => {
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
