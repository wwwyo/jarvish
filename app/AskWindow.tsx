// The window for what Jarvis needs the owner to answer: a permission or Claude's own question. It shows apart from
// the notch, at the screen's top right under the menu bar, where macOS shows its own banners, so a question never
// hides in the conversation and never moves it (src-tauri/src/main.rs, place_ask). It comes in with a short tone
// (chime.ts) and goes once the question is answered, by a click here or by the owner's words, which the panel
// hears. It reads the same conversation as the panel and answers through it; it never takes the focus from the
// owner's app, but for a form the owner starts filling in, and then gives it back once it is answered.
import { listen } from '@tauri-apps/api/event';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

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
  const ask = state.asks.at(-1);
  const askId = ask?.askId ?? null;
  // The question that has stayed open long enough to be shown.
  const [shownId, setShownId] = useState<string | null>(null);
  const card = useRef<HTMLElement>(null);
  // Whether the window took the keys for a form, to give them back once it is answered.
  const typing = useRef(false);
  const takeKeys = () => {
    if (typing.current) return;
    typing.current = true;
    void focusAsk().catch(() => undefined);
  };

  useEffect(() => {
    document.title = t.askLabel;
  }, [t]);

  useEffect(() => {
    if (askId === null) {
      setShownId(null);
      return;
    }
    const timer = setTimeout(() => setShownId(askId), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [askId]);

  // A new question comes in with the tone.
  useEffect(() => {
    if (shownId !== null) chime();
  }, [shownId]);

  // The window takes the card's size and shows; with no question it hides.
  const shown = ask !== undefined && ask.askId === shownId;
  useLayoutEffect(() => {
    if (!shown) {
      void hideAsk().catch(() => undefined);
      if (typing.current) {
        typing.current = false;
        void releaseAsk().catch(() => undefined);
      }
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
      {ask && shown && client ? (
        <AskCard
          key={ask.askId}
          ask={ask}
          onAnswer={(choice, values) => client.answer(ask.askId, choice, values)}
          onTyping={takeKeys}
        />
      ) : null}
    </main>
  );
}
