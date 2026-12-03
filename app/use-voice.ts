// The voice is always on: the panel joins its microphone and speaker to the voice bot (voice.ts) as soon as the
// conversation shows, with no button to press, and joins again by itself when the bot is not running yet or the
// line drops. Only a microphone macOS does not allow stops it, since asking again cannot change that.
import { useEffect, useState } from 'react';
import { retryDelay } from './notch.ts';
import { startVoice, type VoiceLink } from './voice.ts';
import { ORB_FOLLOWS } from './voice-level.ts';

/** What the panel says about the voice, by its key in the words (i18n/). */
export type VoiceNote = 'voiceCut' | 'noEchoCancelling' | 'micNotAllowed' | 'voiceNotJoined';

export type VoiceState = 'joining' | 'on' | 'away' | 'denied';

export interface Voice {
  link: VoiceLink | null;
  state: VoiceState;
  note: VoiceNote | null;
}

export function useVoice(enabled: boolean): Voice {
  const [voice, setVoice] = useState<Voice>({ link: null, state: 'joining', note: null });

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let link: VoiceLink | null = null;
    let joining = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;

    // One way back for every failure: one timer, never a second join while one is under way or on.
    const again = (note: VoiceNote) => {
      if (stopped) return;
      setVoice({ link: null, state: 'away', note });
      clearTimeout(timer);
      timer = setTimeout(join, retryDelay(failures));
      failures += 1;
    };

    const join = async () => {
      if (stopped || joining || link) return;
      joining = true;
      setVoice((now) => ({ ...now, state: now.state === 'away' ? 'away' : 'joining' }));
      let mine: VoiceLink | null = null;
      try {
        const joined = await startVoice(ORB_FOLLOWS, () => {
          // A join that fails ends its line too; only a line that was on comes back this way, the failure below.
          if (mine === null || link !== mine) return;
          link = null;
          again('voiceCut');
        });
        // The panel went while the bot was answering: let the microphone go at once.
        if (stopped) {
          joined.stop();
          return;
        }
        mine = joined;
        link = joined;
        failures = 0;
        setVoice({ link: joined, state: 'on', note: joined.echoCancelled ? null : 'noEchoCancelling' });
      } catch (error) {
        if (stopped) return;
        if (error instanceof DOMException && error.name === 'NotAllowedError') {
          setVoice({ link: null, state: 'denied', note: 'micNotAllowed' });
          return;
        }
        console.warn('[jarvis] voice:', error);
        again('voiceNotJoined');
      } finally {
        joining = false;
      }
    };

    void join();
    return () => {
      stopped = true;
      clearTimeout(timer);
      link?.stop();
    };
  }, [enabled]);

  return voice;
}
