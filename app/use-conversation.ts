// The line both windows keep to the wrapper: connect once the wrapper is up (its token file appears), then
// follow the conversation's events from the start, folded into what the window shows.
import { useEffect, useReducer, useRef, useState } from 'react';
import type { LiveEvent } from '../wrapper/events.ts';
import { type ConversationState, EMPTY, fold, modelPicked } from './conversation.ts';
import { followWrapper } from './i18n/index.ts';
import { connect, type StoredEvent, WrapperClient } from './wrapper.ts';

// One conversation, shared with the voice. ?c=<id> opens another.
const CONVERSATION = new URLSearchParams(location.search).get('c') || 'main';

type Action = { type: 'event'; event: StoredEvent } | { type: 'reset' } | { type: 'model-picked' };

function reducer(state: ConversationState, action: Action): ConversationState {
  if (action.type === 'reset') return EMPTY;
  if (action.type === 'model-picked') return modelPicked(state);
  return fold(state, action.event);
}

export interface Listeners {
  /** Each stored event as it arrives, after it is folded in (replayed ones too). */
  onEvent?: (event: StoredEvent, client: WrapperClient) => void;
  /** Live events, which are never stored (calls to a visual). */
  onLive?: (event: LiveEvent, client: WrapperClient) => void;
}

export function useConversation(listeners: Listeners = {}) {
  const [client, setClient] = useState<WrapperClient | null>(null);
  const [state, dispatch] = useReducer(reducer, EMPTY);
  const latest = useRef(listeners);
  latest.current = listeners;

  useEffect(() => {
    let stopped = false;
    const controller = new AbortController();
    (async () => {
      // The app starts the wrapper; its token file appears once it is up.
      while (!stopped) {
        const connection = await connect();
        if (stopped) return;
        if (connection) {
          // The language may have been picked while this window was closed.
          void followWrapper(connection);
          const it = new WrapperClient(connection, CONVERSATION);
          setClient(it);
          dispatch({ type: 'reset' });
          await it.follow(
            0,
            (event) => {
              dispatch({ type: 'event', event });
              latest.current.onEvent?.(event, it);
            },
            controller.signal,
            (event) => latest.current.onLive?.(event, it),
          );
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    })();
    return () => {
      stopped = true;
      controller.abort();
    };
  }, []);

  return {
    client,
    state,
    modelPicked: () => dispatch({ type: 'model-picked' }),
  };
}
