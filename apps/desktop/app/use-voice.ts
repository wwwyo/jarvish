import type { LiveEvent } from '@meow/server/events.ts';
import { EVENTS } from '@meow/shared/desktop.ts';
import { type HeldKey, sameKeys } from '@meow/shared/dictation-key.ts';
import type { Looking } from '@meow/shared/edge-card.ts';
import type { SentImage } from '@meow/shared/images.ts';
import type { Language } from '@meow/shared/language.ts';
import { listen } from '@tauri-apps/api/event';
import { useEffect, useMemo, useRef, useState } from 'react';

import { muteTone, reactTone } from './chime.ts';
import { DictationLine, heardIntoField } from './dictation-line.ts';
import {
  carryDictation,
  type Destination,
  dictationDestination,
  DictationKey,
  dictationKeySet,
  dictationPressKey,
  dictationType,
  heardShown,
  MEOW,
} from './dictation.ts';
import { MuteAfterReply } from './mute-after.ts';
import { HEARD_HOLD_MS, REACTED_HOLD_MS, retryDelay } from './notch.ts';
import { store, stored } from './storage.ts';
import { type HeardTiming, Talk } from './voice-talk.ts';
import { readHeard } from './voice-words.ts';
import { downloaded, prepareVoice, startVoice, VOICE_CHANGED, type VoiceLink } from './voice.ts';
import { wrapperFetch } from './wrapper-link.ts';
import { type Connection, looking, pointing, saveSetting, type StoredEvent, type WrapperClient } from './wrapper.ts';

export type VoiceNote =
  'voiceCut' | 'noEchoCancelling' | 'micNotAllowed' | 'voiceNotJoined' | 'voiceDownloadFailed' | 'voiceUnsupported';

export type VoiceState = 'preparing' | 'joining' | 'on' | 'away' | 'denied' | 'unsupported' | 'muted';

export interface Voice {
  link: VoiceLink | null;
  level: (() => number) | null;
  state: VoiceState;
  note: VoiceNote | null;
  progress: number | null;
  muted: boolean;
  hearing: string | null;
  talking: boolean;
  heard: boolean;
  reacted: boolean;
  into: Destination;
}

const VOCABULARY_EVERY_MS = 30_000;
const TALK_HOLD_MS = 2_500;
const OWNER_DONE_MS = 4_000;
const PREPARE_EVERY_MS = 1_000;

export interface VoiceInputs {
  enabled: boolean;
  client: WrapperClient | null;
  connection: Connection | null;
  language: Language;
  onUnsent: (text: string, looking: Looking, images: readonly SentImage[]) => void;
  images?: () => Promise<readonly SentImage[]>;
  onImagesBack?: (images: readonly SentImage[]) => void;
}

export interface VoiceControls {
  onEvent: (event: StoredEvent) => void;
  onLive: (event: LiveEvent) => void;
  setMuted: (muted: boolean) => void;
}

export function useVoice(inputs: VoiceInputs): Voice & VoiceControls {
  const [voice, setVoice] = useState<Omit<Voice, 'level'>>({
    link: null,
    state: 'joining',
    note: null,
    progress: null,
    muted: readMuted(),
    hearing: null,
    talking: false,
    heard: false,
    reacted: false,
    into: MEOW,
  });
  const turns = useRef(0);
  const key = useRef<DictationKey | null>(null);
  key.current ??= new DictationKey();
  const wordsAt = useRef(0);
  const stoppedAt = useRef<number | null>(null);
  const latest = useRef(inputs);
  latest.current = inputs;
  const mutedNow = useRef(voice.muted);
  const link = useRef<VoiceLink | null>(null);
  const talk = useRef<Talk | null>(null);
  const talkTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const heardTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ownerTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ownerDone = () => {
    clearTimeout(ownerTimer.current);
    talk.current?.settled();
  };
  const reactedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const setTalking = (talking: boolean) => setVoice((now) => (now.talking === talking ? now : { ...now, talking }));
  useEffect(
    () => () => {
      clearTimeout(talkTimer.current);
      clearTimeout(heardTimer.current);
      clearTimeout(reactedTimer.current);
      clearTimeout(ownerTimer.current);
    },
    [],
  );
  const unsentImages = useRef<readonly SentImage[]>([]);
  const hinted = useRef('');
  const hintOf = () => hinted.current;
  talk.current ??= new Talk({
    send: async (text, looking) => {
      const client = latest.current.client;
      if (!client) throw new Error('Meow is not connected');
      const images = (await latest.current.images?.()) ?? [];
      unsentImages.current = images;
      const result = await client.send(text, crypto.randomUUID(), { voice: true, looking, images });
      unsentImages.current = [];
      if (images.length > 0 && !('turnId' in result)) latest.current.onImagesBack?.(images);
      return result;
    },
    look: looking,
    point: pointing,
    abort: async () => {
      await latest.current.client?.abort();
    },
    unsent: (text, looking) => {
      const images = unsentImages.current;
      unsentImages.current = [];
      latest.current.onUnsent(text, looking, images);
    },
    listening: () => link.current !== null,
    react: () => {
      reactTone();
      clearTimeout(reactedTimer.current);
      setVoice((now) => ({ ...now, reacted: true }));
      reactedTimer.current = setTimeout(
        () => setVoice((now) => (now.reacted ? { ...now, reacted: false } : now)),
        REACTED_HOLD_MS,
      );
    },
    warm: () => void latest.current.client?.warm().catch(() => undefined),
    timing: (timing) => void latest.current.client?.timing(timing).catch(() => undefined),
  });
  const muteAfter = useRef<MuteAfterReply | null>(null);
  muteAfter.current ??= new MuteAfterReply({ mute: () => controls.setMuted(true) });
  const line = useRef<DictationLine | null>(null);
  line.current ??= new DictationLine({
    type: dictationType,
    pressKey: dictationPressKey,
    check: async (said) => (await latest.current.client?.voiceCommand(said)) ?? null,
    open: async (commandId) => (await latest.current.client?.runCommand(commandId)) ?? false,
  });
  const onEvent = useRef((event: StoredEvent) => {
    talk.current?.event(event);
    muteAfter.current?.event(event);
  }).current;
  const dictationOn = useRef(true);
  const readHeardNow = useRef<(() => Promise<void>) | null>(null);
  const onLive = useRef((event: LiveEvent) => {
    if (event.type === 'mute') muteAfter.current?.owe(event.turnId);
    if (event.type === 'setting' && (event.key === 'dictation' || event.key === 'dictation_key'))
      void readHeardNow.current?.();
  }).current;

  const connection = inputs.connection;
  useEffect(() => {
    if (!connection) return;
    let stopped = false;
    let last = '';
    let keySent: HeldKey[] | null = null;
    const read = async () => {
      try {
        const headers = { authorization: `Bearer ${connection.token}` };
        const heard = await readHeard((route) =>
          wrapperFetch(`${connection.baseUrl}${route}`, { headers }).catch(() => null),
        );
        if (!heard || stopped || !talk.current) return;
        const { hint, dictation, dictationKey } = heard;
        dictationOn.current = dictation;
        if (!keySent || !sameKeys(keySent, dictationKey)) {
          const sending = dictationKey;
          await dictationKeySet(sending).then(
            () => (keySent = sending),
            (error) => console.warn('[meow] voice: the dictation key was not set:', error),
          );
        }
        hinted.current = hint;
        if (hint !== last) {
          last = hint;
          link.current?.setHint(hint);
        }
      } catch {}
    };
    readHeardNow.current = read;
    void carryDictation(async (on) => {
      const saved = await saveSetting(connection, 'dictation', on);
      return saved !== null && 'value' in saved;
    }).then(read);
    const timer = setInterval(read, VOCABULARY_EVERY_MS);
    return () => {
      stopped = true;
      readHeardNow.current = null;
      clearInterval(timer);
    };
  }, [connection]);

  const language = inputs.language;
  const languageChanged = useRef<(() => Promise<boolean>) | null>(null);
  useEffect(() => {
    const check = languageChanged.current;
    if (!check) {
      link.current?.setLanguage(language);
      return;
    }
    void check().then((restarted) => {
      if (!restarted) link.current?.setLanguage(latest.current.language);
    });
  }, [language]);

  const on = inputs.enabled && !voice.muted;
  useEffect(() => {
    if (!on) return;
    let stopped = false;
    let held: Promise<Destination> | null = null;
    const unlisten = listen<boolean>(EVENTS.dictationHeld, ({ payload: down }) => {
      if (!down) {
        held = null;
        key.current?.released(performance.now());
        setVoice((now) => (now.into.kind === 'meow' ? now : { ...now, into: MEOW }));
        return;
      }
      if (!dictationOn.current) return;
      const into = dictationDestination().catch(() => MEOW);
      held = into;
      key.current?.pressed(into);
      void into.then((next) => {
        if (!stopped && held === into) setVoice((now) => ({ ...now, into: next }));
      });
    }).catch((error) => {
      console.warn('[meow] voice: cannot hear the dictation key:', error);
      return null;
    });
    return () => {
      stopped = true;
      key.current?.released(Number.NEGATIVE_INFINITY);
      void unlisten.then((stop) => stop?.()).catch(() => undefined);
      setVoice((now) => (now.into.kind === 'meow' ? now : { ...now, into: MEOW }));
    };
  }, [on]);

  const typeHeard = async (text: string, held: Promise<Destination> | null): Promise<boolean> => {
    if (!line.current) return false;
    return heardIntoField(text, held ? await held : null, dictationOn.current, line.current);
  };

  useEffect(() => {
    if (!on) {
      setVoice((now) =>
        now.muted ? { ...now, state: 'muted', note: null, progress: null, hearing: null, talking: false } : now,
      );
      return;
    }
    let stopped = false;
    let joining = false;
    let rejoin = false;
    let retry = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const giveUp = new AbortController();

    const again = (note: VoiceNote) => {
      if (stopped) return;
      key.current?.cut();
      ownerDone();
      setVoice((now) => ({ ...now, link: null, state: 'away', note, progress: null, hearing: null, talking: false }));
      clearTimeout(timer);
      timer = setTimeout(join, retryDelay(failures));
      failures += 1;
    };

    const join = async () => {
      if (stopped || joining || link.current) return;
      joining = true;
      try {
        let readiness = await prepareVoice(retry, latest.current.language);
        retry = false;
        while (!stopped && readiness.supported && !(readiness.kit.ready && readiness.model.ready)) {
          if (readiness.kit.error || readiness.model.error) {
            console.warn('[meow] voice: download:', readiness.kit.error ?? readiness.model.error);
            retry = true;
            again('voiceDownloadFailed');
            return;
          }
          const progress = downloaded(readiness);
          setVoice((now) => ({ ...now, state: 'preparing', note: null, progress }));
          await new Promise((resolve) => setTimeout(resolve, PREPARE_EVERY_MS));
          readiness = await prepareVoice(false, latest.current.language);
        }
        if (stopped) return;
        if (!readiness.supported) {
          setVoice((now) => ({ ...now, state: 'unsupported', note: 'voiceUnsupported', progress: null }));
          return;
        }
        setVoice((now) => ({ ...now, state: now.state === 'away' ? 'away' : 'joining', progress: null }));
        let mine: VoiceLink | null = null;
        const language = latest.current.language;
        const hint = hintOf();
        const joined = await startVoice({
          language,
          hint,
          modelName: readiness.modelName,
          onHeard: (heard) => {
            const heardAll = () => setVoice((now) => (now.hearing === null ? now : { ...now, hearing: null }));
            if (heard.type === 'started') {
              key.current?.started(performance.now());
              clearTimeout(ownerTimer.current);
              talk.current?.warm();
              talk.current?.talking();
              clearTimeout(talkTimer.current);
              setTalking(true);
              clearTimeout(heardTimer.current);
              setVoice((now) => (now.heard ? { ...now, heard: false } : now));
            } else if (heard.type === 'stopped') {
              clearTimeout(ownerTimer.current);
              ownerTimer.current = setTimeout(ownerDone, OWNER_DONE_MS);
              stoppedAt.current = performance.now();
              talk.current?.stopped();
              clearTimeout(talkTimer.current);
              talkTimer.current = setTimeout(() => setTalking(false), TALK_HOLD_MS);
            } else if (
              heard.type === 'turn' ||
              heard.type === 'backchannel' ||
              heard.type === 'missed' ||
              (heard.type === 'words' && heard.text === '')
            ) {
              clearTimeout(talkTimer.current);
              setTalking(false);
            }
            if (heard.type === 'words' && heard.text !== '') clearTimeout(talkTimer.current);
            if (
              heard.type === 'backchannel' ||
              heard.type === 'missed' ||
              (heard.type === 'words' && heard.text === '')
            ) {
              key.current?.ended();
              talk.current?.took();
              ownerDone();
            }
            if (heard.type === 'turn') {
              clearTimeout(ownerTimer.current);
              clearTimeout(heardTimer.current);
              setVoice((now) => ({ ...now, heard: true }));
              heardTimer.current = setTimeout(
                () => setVoice((now) => (now.heard ? { ...now, heard: false } : now)),
                HEARD_HOLD_MS,
              );
            }
            if (heard.type === 'words') {
              wordsAt.current = turns.current;
              const shown = heardShown(heard.text, key.current?.heading() ?? null, dictationOn.current);
              setVoice((now) => (now.hearing === shown ? now : { ...now, hearing: shown }));
            } else if (heard.type === 'backchannel' || heard.type === 'missed') heardAll();
            if (heard.type === 'turn') {
              const turn = ++turns.current;
              const turnAt = performance.now();
              const timing: HeardTiming = { waited: heard.waited, transcribed: heard.transcribed };
              if (stoppedAt.current !== null) timing.closed = turnAt - stoppedAt.current;
              stoppedAt.current = null;
              const held = key.current?.ended() ?? null;
              const looking = talk.current?.took() ?? null;
              const pointing = talk.current?.pointingAtStop() ?? null;
              void typeHeard(heard.text, held)
                .catch(() => true)
                .then(async (typed) => {
                  if (typed) return ownerDone();
                  const ran = await line.current?.command(heard.text);
                  if (ran) {
                    void latest.current.client?.timing({ command: true, ...timing, ...ran }).catch(() => undefined);
                    return ownerDone();
                  }
                  return talk.current?.heard(heard.text, {
                    timing: { ...timing, checked: performance.now() - turnAt },
                    complete: heard.complete,
                    looking,
                    pointing,
                  });
                })
                .finally(() => {
                  if (wordsAt.current < turn) heardAll();
                });
            } else if (heard.type === 'missed') console.warn('[meow] voice: missed a turn:', heard.message);
          },
          onEnd: () => {
            if (mine === null || link.current !== mine) return;
            link.current = null;
            again('voiceCut');
          },
          signal: giveUp.signal,
        });
        if (stopped) {
          joined.stop();
          return;
        }
        mine = joined;
        link.current = joined;
        failures = 0;
        if (latest.current.language !== language) joined.setLanguage(latest.current.language);
        const hintNow = hintOf();
        if (hintNow !== hint) joined.setHint(hintNow);
        void changed();
        setVoice((now) => ({
          ...now,
          link: joined,
          state: 'on',
          note: joined.echoCancelled ? null : 'noEchoCancelling',
          progress: null,
        }));
      } catch (error) {
        if (stopped) return;
        if (error instanceof DOMException && error.name === 'NotAllowedError') {
          setVoice((now) => ({ ...now, link: null, state: 'denied', note: 'micNotAllowed', progress: null }));
          return;
        }
        console.warn('[meow] voice:', error);
        again('voiceNotJoined');
      } finally {
        joining = false;
        if (rejoin && !stopped) {
          rejoin = false;
          restart();
        }
      }
    };

    const restart = () => {
      if (joining) {
        rejoin = true;
        return;
      }
      clearTimeout(timer);
      key.current?.cut();
      link.current?.stop();
      link.current = null;
      void join();
    };
    const changed = async (): Promise<boolean> => {
      const now = link.current;
      if (!now) return false;
      const readiness = await prepareVoice(false, latest.current.language).catch(() => null);
      if (readiness && readiness.modelName !== now.modelName) {
        restart();
        return true;
      }
      return false;
    };
    languageChanged.current = changed;
    const unlisten = listen(VOICE_CHANGED, () => void changed()).catch((error) => {
      console.warn('[meow] voice: cannot hear the settings window:', error);
      return null;
    });

    void join();
    return () => {
      stopped = true;
      giveUp.abort();
      clearTimeout(timer);
      languageChanged.current = null;
      key.current?.cut();
      ownerDone();
      void unlisten.then((stop) => stop?.()).catch(() => undefined);
      link.current?.stop();
      link.current = null;
    };
  }, [on]);

  const linked = voice.link;
  const level = useMemo(() => (linked ? () => linked.level() : null), [linked]);
  const controls = useRef({
    setMuted: (muted: boolean) => {
      if (mutedNow.current === muted) return;
      mutedNow.current = muted;
      muteTone(muted);
      store('jarvis-muted', muted ? 'yes' : 'no');
      setVoice((now) => ({ ...now, muted, ...(muted ? {} : { state: 'joining' as const }) }));
    },
  }).current;
  return { ...voice, level, onEvent, onLive, ...controls };
}

function readMuted(): boolean {
  return stored('jarvis-muted') === 'yes';
}
