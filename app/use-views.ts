// The subjects' windows, kept by the panel, which is always there: a UI piece or a visual Jarvis shows opens the
// window of its subject, or brings it to the front (one window per subject, as many as there are subjects;
// src/ui/blocks.ts), and so does moving something into it (move_to_window); close_window takes one off the screen; a window the owner closes is told to the wrapper,
// so Jarvis knows what showed in it is gone. When the app starts, the windows still open in the conversation's
// record open again. Jarvis's calls to a visual whose window is not open are answered here, since no window
// holds it.
import { listen } from '@tauri-apps/api/event';
import { useEffect, useRef } from 'react';

import type { LiveEvent } from '../wrapper/events.ts';
import { type ConversationState, EMPTY, shownParts, windowOf, windowParts } from './conversation.ts';
import { showLanguage } from './i18n/index.ts';
import { viewWidth } from './use-fit.ts';
import { isLive, toReopen } from './views.ts';
import { answerVoice } from './voice-call.ts';
import { closeView, openView, type StoredEvent, viewOpen, type WrapperClient } from './wrapper.ts';

/** What the app (src-tauri/src/main.rs) says when the owner closes a subject's window. */
const VIEW_CLOSED = 'view-closed';

export function useViews() {
  const latest = useRef<{ client: WrapperClient | null; state: ConversationState }>({ client: null, state: EMPTY });
  const reopened = useRef<WrapperClient | null>(null);

  useEffect(() => {
    const stop = listen<string>(VIEW_CLOSED, (event) => {
      if (typeof event.payload !== 'string') return;
      void latest.current.client?.closeWindow(event.payload).catch(() => undefined);
    });
    return () => void stop.then((unlisten) => unlisten()).catch(() => undefined);
  }, []);

  return {
    /**
     * Something new to show, or moved, opens its subject's window or brings it to the front; reading the
     * conversation back opens none. (The window something moved out of closes itself when it is left empty.)
     */
    onEvent(event: StoredEvent) {
      if (!isLive(event)) return;
      const { state } = latest.current;
      if (event.type === 'moved') void openView(event.to, null, widthOf(state, event.to)).catch(() => undefined);
      else if (event.type === 'ui' || event.type === 'visual') {
        const window = windowOf(event);
        const width = event.type === 'visual' ? viewWidth(true) : widthOf(state, window);
        void openView(window, event.type === 'visual' ? event.title : null, width).catch(() => undefined);
      }
    },
    onLive(event: LiveEvent, client: WrapperClient) {
      if (event.type === 'close-window') void closeView(event.window).catch(() => undefined);
      else if (event.type === 'visual-call') void answerUnheld(event, client, latest.current.state);
      else if (event.type === 'language') showLanguage(event.language);
      else if (event.type === 'voice-call')
        void answerVoice(event).then((answer) => client.answerVoiceCall(event.callId, answer).catch(() => false));
    },
    /** The connection and what the conversation shows now, for the calls above. */
    follow(client: WrapperClient | null, state: ConversationState) {
      latest.current = { client, state };
      if (client && reopened.current !== client) {
        reopened.current = client;
        void reopen(client, () => latest.current.state);
      }
    },
  };
}

/** Opens again, one after another, the windows still open in the record, the newest last so it is in front. */
async function reopen(client: WrapperClient, state: () => ConversationState): Promise<void> {
  const windows = toReopen(await client.windows().catch(() => null));
  for (const { window, title } of windows)
    await openView(window, title, widthOf(state(), window)).catch(() => undefined);
}

/** How wide a subject's window opens: as its page will ask, wide when a visual is in it. */
function widthOf(state: ConversationState, window: string): number {
  return viewWidth(windowParts(state, window).some(({ part }) => part.type === 'visual'));
}

/**
 * Answers a call to a visual no window holds: one not shown, or one whose window is closed (the app started
 * again, or the window has not opened). An open window answers for its own visuals.
 */
async function answerUnheld(
  event: Extract<LiveEvent, { type: 'visual-call' }>,
  client: WrapperClient,
  state: ConversationState,
): Promise<void> {
  const shown = shownParts(state).find(({ part }) => part.type === 'visual' && part.visualId === event.visualId);
  if (shown && (await viewOpen(shown.part.window).catch(() => true))) return;
  const error = shown
    ? `The window "${shown.part.window}" this visual was in is not open, so it cannot be reached. Show it again with show_visual to use it.`
    : 'This visual is not shown in any window.';
  await client.answerVisualCall(event.callId, { error }).catch(() => false);
}
