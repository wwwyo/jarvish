import { listen } from '@tauri-apps/api/event';
import { useEffect, useRef } from 'react';

import { EVENTS } from '../src/desktop.ts';
import type { LiveEvent } from '../wrapper/events.ts';
import { type ConversationState, EMPTY, shownParts, spaceOf, spaceParts } from './conversation.ts';
import { showLanguage } from './i18n/index.ts';
import { isLive, toReopen } from './space-window.ts';
import { spaceWidth } from './use-fit.ts';
import { answerVoice } from './voice-call.ts';
import { closeSpace, openSpace, spaceOpen, type StoredEvent, type WrapperClient } from './wrapper.ts';

export function useSpaces() {
  const latest = useRef<{ client: WrapperClient | null; state: ConversationState }>({ client: null, state: EMPTY });
  const reopened = useRef<WrapperClient | null>(null);

  useEffect(() => {
    const stop = listen<string>(EVENTS.spaceClosed, (event) => {
      if (typeof event.payload !== 'string') return;
      void latest.current.client?.closeSpace(event.payload).catch(() => undefined);
    });
    return () => void stop.then((unlisten) => unlisten()).catch(() => undefined);
  }, []);

  return {
    onEvent(event: StoredEvent) {
      if (!isLive(event)) return;
      const { state } = latest.current;
      if (event.type === 'moved') void openSpace(event.to, null, widthOf(state, event.to)).catch(() => undefined);
      else if (event.type === 'ui' || event.type === 'visual') {
        const space = spaceOf(event);
        const width = event.type === 'visual' ? spaceWidth(true) : widthOf(state, space);
        void openSpace(space, event.type === 'visual' ? event.title : null, width).catch(() => undefined);
      }
    },
    onLive(event: LiveEvent, client: WrapperClient) {
      if (event.type === 'close-space') void closeSpace(event.space).catch(() => undefined);
      else if (event.type === 'visual-call') void answerUnheld(event, client, latest.current.state);
      else if (event.type === 'language') showLanguage(event.language);
      else if (event.type === 'voice-call')
        void answerVoice(event).then((answer) => client.answerVoiceCall(event.callId, answer).catch(() => false));
    },
    follow(client: WrapperClient | null, state: ConversationState) {
      latest.current = { client, state };
      if (client && reopened.current !== client) {
        reopened.current = client;
        void reopen(client, () => latest.current.state);
      }
    },
  };
}

async function reopen(client: WrapperClient, state: () => ConversationState): Promise<void> {
  const spaces = toReopen(await client.spaces().catch(() => null));
  for (const { space, title } of spaces) await openSpace(space, title, widthOf(state(), space)).catch(() => undefined);
}

function widthOf(state: ConversationState, space: string): number {
  return spaceWidth(spaceParts(state, space).some(({ part }) => part.type === 'visual'));
}

async function answerUnheld(
  event: Extract<LiveEvent, { type: 'visual-call' }>,
  client: WrapperClient,
  state: ConversationState,
): Promise<void> {
  const shown = shownParts(state).find(({ part }) => part.type === 'visual' && part.visualId === event.visualId);
  if (shown && (await spaceOpen(shown.part.space).catch(() => true))) return;
  const error = shown
    ? `The space "${shown.part.space}" this visual was in is not open, so it cannot be reached. Show it again with show_visual to use it.`
    : 'This visual is not shown in any space.';
  await client.answerVisualCall(event.callId, { error }).catch(() => false);
}
