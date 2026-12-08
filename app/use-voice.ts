import { listen } from '@tauri-apps/api/event';
import { useEffect, useMemo, useRef, useState } from 'react';

import type { Language } from '../src/language.ts';
import type { LiveEvent } from '../wrapper/events.ts';
import { muteTone, reactTone } from './chime.ts';
import {
  type Destination,
  DESTINATION_EVERY_MS,
  dictate,
  dictationDestination,
  dictationFieldContext,
  dictationPressReturn,
  dictationType,
  JARVIS,
  readDictationOn,
  sameDestination,
  turnGoes,
} from './dictation.ts';
import type { Messages } from './i18n/index.ts';
import { MuteAfterReply } from './mute-after.ts';
import { type Pace, turnsReading } from './notch-line.ts';
import { HEARD_HOLD_MS, REACTED_HOLD_MS, retryDelay } from './notch.ts';
import { readSpeed } from './speech-speed.ts';
import { ORB_FOLLOWS } from './voice-level.ts';
import { Talk } from './voice-talk.ts';
import { recognitionHint, vocabularyFrom } from './voice-words.ts';
import { downloaded, prepareVoice, startVoice, VOICE_CHANGED, type VoiceLink } from './voice.ts';
import { wrapperFetch } from './wrapper-link.ts';
import {
  type Connection,
  lookingSpace,
  type StoredEvent,
  tidyDictation,
  warmDictation,
  type WrapperClient,
} from './wrapper.ts';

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
  speaking: boolean;
  saying: string | null;
  pace: Pace | null;
  reading: readonly string[];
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
  words: Messages;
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
    speaking: false,
    saying: null,
    pace: null,
    reading: [],
    into: JARVIS,
  });
  const turns = useRef(0);
  const intoNow = useRef<Destination>(JARVIS);
  const startedInto = useRef<Promise<Destination> | null>(null);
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
  const readTurns = useRef(new Map<string, boolean>());
  const withReading = <T extends Pick<Voice, 'speaking' | 'reading'>>(now: T): T => {
    const reading = turnsReading(readTurns.current, now.speaking);
    return sameList(reading, now.reading) ? now : { ...now, reading };
  };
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
  const hinted = useRef('');
  const hintOf = () => hinted.current || recognitionHint(talk.current?.words ?? []);
  talk.current ??= new Talk({
    send: (text, looking) => {
      const client = latest.current.client;
      if (!client) return Promise.reject(new Error('Jarvis is not connected'));
      return client.send(text, crypto.randomUUID(), { voice: true, looking });
    },
    look: lookingSpace,
    abort: async () => {
      await latest.current.client?.abort();
    },
    speak: (text, started, shown) => link.current?.speak(text, started, shown),
    hush: () => link.current?.hush(),
    speaks: () => link.current !== null,
    pause: () => link.current?.pause(),
    resume: () => link.current?.resume(),
    holds: () => link.current?.holds() ?? false,
    reading: (turnId, now) => {
      const turns = readTurns.current;
      if (now === 'off') turns.delete(turnId);
      else if (now === 'ended') {
        if (turns.has(turnId)) turns.set(turnId, true);
      } else if (!turns.has(turnId)) turns.set(turnId, false);
      setVoice(withReading);
    },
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
    get lines() {
      const t = latest.current.words;
      return { unreachable: t.voiceUnreachable, answerFailed: t.voiceAnswerFailed, closedAlready: t.voiceActionClosed };
    },
  });
  const muteAfter = useRef<MuteAfterReply | null>(null);
  muteAfter.current ??= new MuteAfterReply({ mute: () => controls.setMuted(true) });
  const onEvent = useRef((event: StoredEvent) => {
    talk.current?.event(event);
    muteAfter.current?.event(event);
  }).current;
  const onLive = useRef((event: LiveEvent) => {
    if (event.type === 'mute') muteAfter.current?.owe(event.turnId);
  }).current;

  const connection = inputs.connection;
  useEffect(() => {
    if (!connection) return;
    let stopped = false;
    let last = '';
    const read = async () => {
      try {
        const headers = { authorization: `Bearer ${connection.token}` };
        const [response, assistant] = await Promise.all([
          wrapperFetch(`${connection.baseUrl}/vocabulary`, { headers }),
          wrapperFetch(`${connection.baseUrl}/assistant`, { headers }).catch(() => null),
        ]);
        if (!response.ok || stopped || !talk.current) return;
        const body: unknown = await response.json();
        const named: unknown = assistant?.ok ? await assistant.json().catch(() => null) : null;
        if (stopped) return;
        const words = vocabularyFrom(body);
        talk.current.words = words;
        const calling = (named as { calling?: unknown } | null)?.calling;
        const hint = recognitionHint(
          typeof calling === 'string' && calling !== ''
            ? [{ word: calling, readings: [], mistakes: [] }, ...words]
            : words,
        );
        hinted.current = hint;
        if (hint !== last) {
          last = hint;
          link.current?.setHint(hint);
        }
      } catch {}
    };
    void read();
    const timer = setInterval(read, VOCABULARY_EVERY_MS);
    return () => {
      stopped = true;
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
    let asking = false;
    const ask = async () => {
      if (asking) return;
      asking = true;
      const next = await destinationNow();
      asking = false;
      if (stopped) return;
      const connection = latest.current.connection;
      if (next.kind === 'field' && intoNow.current.kind !== 'field' && connection) {
        void warmDictation(connection).catch(() => undefined);
      }
      intoNow.current = next;
      link.current?.close(next.kind === 'secure');
      setVoice((now) => (sameDestination(now.into, next) ? now : { ...now, into: next }));
    };
    void ask();
    const timer = setInterval(ask, DESTINATION_EVERY_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
      intoNow.current = JARVIS;
      link.current?.close(false);
      setVoice((now) => (now.into.kind === 'jarvis' ? now : { ...now, into: JARVIS }));
    };
  }, [on]);

  const typeHeard = async (text: string, started: Promise<Destination> | null): Promise<boolean> => {
    const into = started ? await started : intoNow.current;
    const goes = turnGoes(into, intoNow.current, readDictationOn());
    if (goes !== 'field' || into.kind !== 'field') return goes === 'nowhere';
    const connection = latest.current.connection;
    await dictate(text, into, talk.current?.words ?? [], {
      context: dictationFieldContext,
      tidy: (fixed, context) =>
        connection ? tidyDictation(connection, { text: fixed, context }) : Promise.resolve(fixed),
      type: dictationType,
      pressReturn: dictationPressReturn,
    });
    return true;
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
    const turnsRead = readTurns.current;

    const again = (note: VoiceNote) => {
      if (stopped) return;
      ownerDone();
      readTurns.current.clear();
      setVoice((now) => ({
        ...now,
        link: null,
        state: 'away',
        note,
        progress: null,
        hearing: null,
        talking: false,
        speaking: false,
        saying: null,
        pace: null,
        reading: [],
      }));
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
            console.warn('[jarvis] voice: download:', readiness.kit.error ?? readiness.model.error);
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
          speed: readSpeed,
          modelName: readiness.modelName,
          follows: ORB_FOLLOWS,
          onHeard: (heard) => {
            const heardAll = () => setVoice((now) => (now.hearing === null ? now : { ...now, hearing: null }));
            if (heard.type === 'started') {
              startedInto.current = destinationNow();
              clearTimeout(ownerTimer.current);
              talk.current?.warm();
              talk.current?.talking();
              clearTimeout(talkTimer.current);
              setTalking(true);
              clearTimeout(heardTimer.current);
              setVoice((now) => (now.heard ? { ...now, heard: false } : now));
            } else if (heard.type === 'stopped') {
              talk.current?.quiet();
              clearTimeout(ownerTimer.current);
              ownerTimer.current = setTimeout(ownerDone, OWNER_DONE_MS);
              stoppedAt.current = performance.now();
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
              setVoice((now) => ({ ...now, hearing: heard.text || null }));
            } else if (heard.type === 'backchannel' || heard.type === 'missed') heardAll();
            if (heard.type === 'turn') {
              const turn = ++turns.current;
              const closed = stoppedAt.current === null ? undefined : performance.now() - stoppedAt.current;
              stoppedAt.current = null;
              const started = startedInto.current;
              startedInto.current = null;
              const looking = talk.current?.took() ?? null;
              void typeHeard(heard.text, started)
                .catch(() => true)
                .then((typed) => {
                  if (typed) return ownerDone();
                  return talk.current?.heard(heard.text, { closedMs: closed, complete: heard.complete, looking });
                })
                .finally(() => {
                  if (wordsAt.current < turn) heardAll();
                });
            } else if (heard.type === 'interrupt') {
              muteAfter.current?.cutIn();
              talk.current?.cutIn();
            } else if (heard.type === 'missed') console.warn('[jarvis] voice: missed a turn:', heard.message);
          },
          onSpeaking: (speaking) => {
            muteAfter.current?.speaking(speaking);
            setVoice((now) => withReading(now.speaking === speaking ? now : { ...now, speaking }));
          },
          onSaying: (saying, pace) =>
            setVoice((now) =>
              now.saying === saying && now.pace === (pace ?? null) ? now : { ...now, saying, pace: pace ?? null },
            ),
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
        joined.close(intoNow.current.kind === 'secure');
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
        console.warn('[jarvis] voice:', error);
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
      if (link.current === now) now.warm();
      return false;
    };
    languageChanged.current = changed;
    const unlisten = listen(VOICE_CHANGED, () => void changed()).catch((error) => {
      console.warn('[jarvis] voice: cannot hear the settings window:', error);
      return null;
    });

    void join();
    return () => {
      stopped = true;
      giveUp.abort();
      clearTimeout(timer);
      languageChanged.current = null;
      ownerDone();
      void unlisten.then((stop) => stop?.()).catch(() => undefined);
      link.current?.stop();
      link.current = null;
      turnsRead.clear();
      setVoice((now) => (now.reading.length === 0 ? now : { ...now, reading: [] }));
    };
  }, [on]);

  const linked = voice.link;
  const level = useMemo(() => (linked ? () => linked.level() : null), [linked]);
  const controls = useRef({
    setMuted: (muted: boolean) => {
      if (mutedNow.current === muted) return;
      mutedNow.current = muted;
      muteTone(muted);
      keep(MUTED_KEY, muted ? 'yes' : 'no');
      setVoice((now) => ({ ...now, muted, ...(muted ? {} : { state: 'joining' as const }) }));
    },
  }).current;
  return { ...voice, level, onEvent, onLive, ...controls };
}

async function destinationNow(): Promise<Destination> {
  if (!readDictationOn()) return JARVIS;
  return dictationDestination().catch(() => JARVIS);
}

const MUTED_KEY = 'jarvis-muted';
function readMuted(): boolean {
  try {
    return localStorage.getItem(MUTED_KEY) === 'yes';
  } catch {
    return false;
  }
}

function keep(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}
