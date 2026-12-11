import { listen } from '@tauri-apps/api/event';
import { useEffect, useRef } from 'react';

import { EVENTS } from '../src/desktop.ts';
import type { LiveEvent } from '../wrapper/events.ts';
import { type ConversationState, EMPTY, shownParts, spaceOf } from './conversation.ts';
import { storedLanguage } from './i18n/index.ts';
import { answerAppSetting, NATIVE_SIDE } from './settings.ts';
import { isLive, toReopen } from './space-window.ts';
import { SPACE_WIDTH } from './use-fit.ts';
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
      if (event.type === 'moved') void openSpace(event.to, null, SPACE_WIDTH).catch(() => undefined);
      else if (event.type === 'visual') void openSpace(spaceOf(event), event.title, SPACE_WIDTH).catch(() => undefined);
    },
    onLive(event: LiveEvent, client: WrapperClient) {
      if (event.type === 'close-space') void closeSpace(event.space).catch(() => undefined);
      else if (event.type === 'visual-call') void answerUnheld(event, client, latest.current.state);
      else if (event.type === 'app-call') {
        const change = event.call.method === 'set' ? event.call.setting : undefined;
        void answerAppSetting(NATIVE_SIDE, storedLanguage(), change).then((answer) =>
          client.answerAppCall(event.callId, answer).catch(() => false),
        );
      }
    },
    follow(client: WrapperClient | null, state: ConversationState) {
      latest.current = { client, state };
      if (client && reopened.current !== client) {
        reopened.current = client;
        void reopen(client);
      }
    },
  };
}

async function reopen(client: WrapperClient): Promise<void> {
  const spaces = toReopen(await client.spaces().catch(() => null));
  for (const { space, title } of spaces) await openSpace(space, title, SPACE_WIDTH).catch(() => undefined);
}

async function answerUnheld(
  event: Extract<LiveEvent, { type: 'visual-call' }>,
  client: WrapperClient,
  state: ConversationState,
): Promise<void> {
  const shown = shownParts(state).find(({ part }) => part.visualId === event.visualId);
  if (shown && (await spaceOpen(shown.part.space).catch(() => true))) return;
  const error = shown
    ? `The space "${shown.part.space}" this visual was in is not open, so it cannot be reached. Show it again with show_visual to use it.`
    : 'This visual is not shown in any space.';
  await client.answerVisualCall(event.callId, { error }).catch(() => false);
}
