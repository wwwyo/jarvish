import type { LiveEvent } from '../wrapper/events.ts';
import { answerFieldCall } from './dictation.ts';
import { storedLanguage } from './i18n/index.ts';
import { answerAppSetting, NATIVE_SIDE } from './settings.ts';
import { SPACE_WIDTH } from './use-fit.ts';
import { openSpace, spaceOpen, type WrapperClient } from './wrapper.ts';

export function useSpaces() {
  return {
    onLive(event: LiveEvent, client: WrapperClient) {
      if (event.type === 'space-changed' && event.frame !== undefined) {
        void openSpace(event.space, null, SPACE_WIDTH).catch(() => undefined);
      } else if (event.type === 'frame-call') void openToAnswer(event.space);
      else if (event.type === 'app-call') {
        const change = event.call.method === 'set' ? event.call.setting : undefined;
        void answerAppSetting(NATIVE_SIDE, storedLanguage(), change).then((answer) =>
          client.answerAppCall(event.callId, answer).catch(() => false),
        );
      } else if (event.type === 'field-call') {
        void answerFieldCall(event.call).then((answer) =>
          client.answerFieldCall(event.callId, answer).catch(() => false),
        );
      }
    },
  };
}

async function openToAnswer(space: string): Promise<void> {
  if (await spaceOpen(space).catch(() => true)) return;
  await openSpace(space, null, SPACE_WIDTH).catch(() => undefined);
}
