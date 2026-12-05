// The voice is always on: once the conversation shows, the panel gets the voice ready (the listener's kit and the
// transcription model picked in the settings window download the first time), takes the microphone and listens,
// with no button to press. It starts again by itself after a failure, and when the owner picks another
// transcription model. Only a microphone macOS does not allow, a computer the voice does not run on, or the owner
// muting it in the notch stops it; muted, the microphone is let go of until it is unmuted.
import { listen } from '@tauri-apps/api/event';
import { useEffect, useMemo, useRef, useState } from 'react';

import type { Language } from '../src/language.ts';
import type { LiveEvent } from '../wrapper/events.ts';
import { muteTone, reactTone } from './chime.ts';
import type { Messages } from './i18n/index.ts';
import { MuteAfterReply } from './mute-after.ts';
import { type Pace, turnsReading } from './notch-line.ts';
import { HEARD_HOLD_MS, REACTED_HOLD_MS, retryDelay } from './notch.ts';
import { readSpeed } from './speech-speed.ts';
import { ORB_FOLLOWS } from './voice-level.ts';
import { Talk } from './voice-talk.ts';
import { recognitionHint, vocabularyFrom } from './voice-words.ts';
import { downloaded, prepareVoice, startVoice, VOICE_CHANGED, type VoiceLink } from './voice.ts';
import type { Connection, StoredEvent, WrapperClient } from './wrapper.ts';

/** What the panel says about the voice, by its key in the words (i18n/). */
export type VoiceNote =
  'voiceCut' | 'noEchoCancelling' | 'micNotAllowed' | 'voiceNotJoined' | 'voiceDownloadFailed' | 'voiceUnsupported';

export type VoiceState = 'preparing' | 'joining' | 'on' | 'away' | 'denied' | 'unsupported' | 'muted';

export interface Voice {
  link: VoiceLink | null;
  /**
   * How loud the voice heard now is, from 0 to 1, read once a frame for the notch's bars: 0 unless someone speaks
   * (voice-level.ts, audible). Null while the voice is off.
   */
  level: (() => number) | null;
  state: VoiceState;
  note: VoiceNote | null;
  /** While the voice downloads what it needs: how far, from 0 to 1. */
  progress: number | null;
  /** The owner muted the microphone in the notch: nothing is heard until they unmute it. */
  muted: boolean;
  /** The owner's words so far while they talk, phrase by phrase, until their turn ends; null otherwise. */
  hearing: string | null;
  /**
   * The owner is talking: true from the moment the listener hears them start, before any word is taken down,
   * until their turn ends (or, when what was heard turns out to be no words, a moment after they stop).
   */
  talking: boolean;
  /** The owner's turn just ended: true for HEARD_HOLD_MS, so the notch shows it was taken. */
  heard: boolean;
  /**
   * Jarvis just answered the owner's words with a reaction instead of words: true for REACTED_HOLD_MS, so the notch
   * nods.
   */
  reacted: boolean;
  /** Jarvis is reading aloud now. */
  speaking: boolean;
  /** The sentence Jarvis is reading aloud now, as written; null while it is not. */
  saying: string | null;
  /** How far through `saying` the voice is: the part the piece playing reads, and since when, for how long. */
  pace: Pace | null;
  /**
   * The turns whose answers the voice reads aloud now or is about to: the open card shows them only as far as they
   * have been read (notch-line.ts, readSoFar).
   */
  reading: readonly string[];
}

/** How often the vocabulary is read again, so a word Jarvis just added counts from the next few sentences. */
const VOCABULARY_EVERY_MS = 30_000;
/**
 * How long after the owner stops the notch still counts them as talking when no words came yet: a phrase is taken
 * down after a short pause, so the card does not close between the pause and the words.
 */
const TALK_HOLD_MS = 2_500;
/** How often the downloads are asked about while they run. */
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
  /** The conversation's live events: Jarvis asking to mute (microphone_mute). */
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
  });
  // Turns heard so far, and how many there were when the last words came: words heard after a turn are the next one's.
  const turns = useRef(0);
  const wordsAt = useRef(0);
  /** When the listener last heard the owner stop, for the timings of the turn that follows. */
  const stoppedAt = useRef<number | null>(null);
  const latest = useRef(inputs);
  latest.current = inputs;
  /** The mute as last set, read where the state is not current yet. */
  const mutedNow = useRef(voice.muted);
  const link = useRef<VoiceLink | null>(null);
  const talk = useRef<Talk | null>(null);
  // When the owner stopped with no words yet, and when the turn just heard stops showing as heard.
  const talkTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const heardTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reactedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The turns whose answers are read aloud, each with whether its turn has ended (Talk, reading).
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
    },
    [],
  );
  // The hint the voice is given: the way the owner calls the assistant, then the vocabulary. Every start of the voice
  // (the first, after a cut, after unmuting) takes it from here.
  const hinted = useRef('');
  const hintOf = () => hinted.current || recognitionHint(talk.current?.words ?? []);
  talk.current ??= new Talk({
    send: (text) => {
      const client = latest.current.client;
      if (!client) return Promise.reject(new Error('Jarvis is not connected'));
      return client.send(text, crypto.randomUUID(), { voice: true });
    },
    abort: async () => {
      await latest.current.client?.abort();
    },
    speak: (text, started, shown) => link.current?.speak(text, started, shown),
    hush: () => link.current?.hush(),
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
      return { unreachable: t.voiceUnreachable, answerFailed: t.voiceAnswerFailed, closedAlready: t.voiceAskClosed };
    },
  });
  // Jarvis was asked to mute (microphone_mute): the button's own mute, once its reply has been read aloud.
  const muteAfter = useRef<MuteAfterReply | null>(null);
  muteAfter.current ??= new MuteAfterReply({ mute: () => controls.setMuted(true) });
  const onEvent = useRef((event: StoredEvent) => {
    talk.current?.event(event);
    muteAfter.current?.event(event);
  }).current;
  const onLive = useRef((event: LiveEvent) => {
    if (event.type === 'mute') muteAfter.current?.owe(event.turnId);
  }).current;

  // The vocabulary and the way the owner calls the assistant, read again now and then while the wrapper is there.
  const connection = inputs.connection;
  useEffect(() => {
    if (!connection) return;
    let stopped = false;
    let last = '';
    const read = async () => {
      try {
        const headers = { authorization: `Bearer ${connection.token}` };
        const [response, assistant] = await Promise.all([
          fetch(`${connection.baseUrl}/vocabulary`, { headers }),
          fetch(`${connection.baseUrl}/assistant`, { headers }).catch(() => null),
        ]);
        if (!response.ok || stopped || !talk.current) return;
        const body: unknown = await response.json();
        const named: unknown = assistant?.ok ? await assistant.json().catch(() => null) : null;
        if (stopped) return;
        const words = vocabularyFrom(body);
        talk.current.words = words;
        // The way the owner calls the assistant is heard first.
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
      } catch {
        // A wrapper that cannot be reached leaves the list as it was.
      }
    };
    void read();
    const timer = setInterval(read, VOCABULARY_EVERY_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [connection]);

  // A new pick in the settings window is heard and read in from the next sentence. A language whose model is another
  // (each has its own default) starts the voice again with it.
  const language = inputs.language;
  const languageChanged = useRef<(() => Promise<boolean>) | null>(null);
  useEffect(() => {
    const check = languageChanged.current;
    if (!check) {
      link.current?.setLanguage(language);
      return;
    }
    // Asked first, so the model loaded now is never told a language it does not know.
    void check().then((restarted) => {
      if (!restarted) link.current?.setLanguage(latest.current.language);
    });
  }, [language]);

  const on = inputs.enabled && !voice.muted;
  useEffect(() => {
    if (!on) {
      if (voice.muted) {
        setVoice((now) => ({ ...now, state: 'muted', note: null, progress: null, hearing: null, talking: false }));
      }
      return;
    }
    let stopped = false;
    let joining = false;
    let rejoin = false;
    let retry = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    /** Ends a start under way when the panel goes. */
    const giveUp = new AbortController();
    const turnsRead = readTurns.current;

    // One way back for every failure: one timer, never a second join while one is under way or on.
    const again = (note: VoiceNote) => {
      if (stopped) return;
      // Nothing is read aloud without the voice: the card shows every answer whole.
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
        // What the voice needs, downloaded the first time.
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
          // Read again for each sentence: the owner picks it in the settings window (speech-speed.ts).
          speed: readSpeed,
          modelName: readiness.modelName,
          follows: ORB_FOLLOWS,
          onHeard: (heard) => {
            const heardAll = () => setVoice((now) => (now.hearing === null ? now : { ...now, hearing: null }));
            // The owner talking opens the notch at once, before their words are taken down.
            if (heard.type === 'started') {
              // Jarvis gets ready while the owner talks, so its start does not hold up the answer.
              talk.current?.warm();
              // Talking again soon after a turn was sent may carry it on (voice-talk.ts).
              talk.current?.talking();
              clearTimeout(talkTimer.current);
              setTalking(true);
              // New speech ends the stillness at once: the bars follow the voice again.
              clearTimeout(heardTimer.current);
              setVoice((now) => (now.heard ? { ...now, heard: false } : now));
            } else if (heard.type === 'stopped') {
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
            if (heard.type === 'turn') {
              // For a moment the bars stand still: what the owner said was taken.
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
              // The words stay until they are sent, when the conversation shows them as the owner's; the next
              // turn's words, heard meanwhile, stay.
              const turn = ++turns.current;
              const closed = stoppedAt.current === null ? undefined : performance.now() - stoppedAt.current;
              stoppedAt.current = null;
              void (
                talk.current?.heard(heard.text, { closedMs: closed, complete: heard.complete }) ?? Promise.resolve()
              ).finally(() => {
                if (wordsAt.current < turn) heardAll();
              });
            } else if (heard.type === 'interrupt') {
              // Dropped first: the cut stops the voice, which would let a mute that waited on it through.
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
        // The panel went while the voice was getting ready: let the microphone go at once.
        if (stopped) {
          joined.stop();
          return;
        }
        mine = joined;
        link.current = joined;
        failures = 0;
        // What changed while it started counts from now.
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

    // Another model picked: listened with from the next start (downloaded first when it is new).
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
    /** Starts the voice again when another transcription model is chosen; true when it did. */
    const changed = async (): Promise<boolean> => {
      const now = link.current;
      if (!now) return false;
      const readiness = await prepareVoice(false, latest.current.language).catch(() => null);
      // Another transcription model is chosen (by the owner, or as the new language's default): start again with it.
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
      void unlisten.then((stop) => stop?.()).catch(() => undefined);
      link.current?.stop();
      link.current = null;
      // Nothing more is read aloud (muted, or the panel goes): the card shows every answer whole.
      turnsRead.clear();
      setVoice((now) => (now.reading.length === 0 ? now : { ...now, reading: [] }));
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Muting is read from the state it changes.
  }, [on]);

  const linked = voice.link;
  const level = useMemo(() => (linked ? () => linked.level() : null), [linked]);
  const controls = useRef({
    setMuted: (muted: boolean) => {
      // Asked again for what already holds (Jarvis muting a muted microphone): no tone, no change.
      if (mutedNow.current === muted) return;
      mutedNow.current = muted;
      muteTone(muted);
      keep(MUTED_KEY, muted ? 'yes' : 'no');
      setVoice((now) => ({ ...now, muted, ...(muted ? {} : { state: 'joining' as const }) }));
    },
  }).current;
  return { ...voice, level, onEvent, onLive, ...controls };
}

const MUTED_KEY = 'jarvis-muted';
/** The owner's last mute, kept in the panel's own storage; unreadable storage keeps the default. */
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
  } catch {
    // Kept for this run only.
  }
}

/** The same turns in the same order. */
function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}
