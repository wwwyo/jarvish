import { listen } from '@tauri-apps/api/event';
import { Button } from '@ui-sdk/react/button';
import { createInputController, Textarea } from '@ui-sdk/react/textarea';
import { AlertCircle, Lock, Mic, MicOff, RotateCw, TextCursorInput } from 'lucide-react';
import {
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  type UIEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { EVENTS } from '../src/desktop.ts';
import type { Looking } from '../src/edge-card.ts';
import { piecesIn, shownText, type TextPiece, textPieces, writtenAfter } from '../src/links.ts';
import type { LiveEvent } from '../wrapper/events.ts';
import { CardStack, type StackItem } from './CardStack.tsx';
import { type Item, latestSnippets, orbState, outsideNotices, recentExchanges } from './conversation.ts';
import type { Destination } from './dictation.ts';
import { type Messages, useLanguage, useMessages } from './i18n/index.ts';
import { LinkedText } from './LinkedText.tsx';
import {
  answerText,
  captionFrames,
  captionShift,
  LINE_HOLD_MS,
  type NotchLine,
  notchLine,
  type Pace,
  readSoFar,
  type Spoken,
  spokenIn,
  unfolded,
} from './notch-line.ts';
import { glassPane, opensOnClick, signalOf, type SignalState } from './notch.ts';
import { NotchSignal } from './Notch.tsx';
import { NoticeCard } from './NoticeCard.tsx';
import { Onboarding } from './Onboarding.tsx';
import { SignIn } from './SignIn.tsx';
import { SnippetCard } from './SnippetCard.tsx';
import { ContextMeter } from './StatusBar.tsx';
import { SwipeAway } from './SwipeAway.tsx';
import { closesOnKey, inTypeBox, refocusesOnClick, startsTyping, typedText } from './type-box.ts';
import { useConversation } from './use-conversation.ts';
import { useLinger } from './use-linger.ts';
import { useSpaces } from './use-spaces.ts';
import { useVoice, type Voice, type VoiceControls } from './use-voice.ts';
import { Listening } from './VoiceMarks.tsx';
import {
  focusPanel,
  looking,
  openContext,
  placePanel,
  releasePanel,
  type ScreenTop,
  SetupClient,
  type SetupView,
  showSettings,
  SignInClient,
  type SignInState,
  type StoredEvent,
} from './wrapper.ts';

interface Unsent {
  text: string;
  key: string;
  looking: Looking;
}

const SIGN_IN_CHECKS = 5;

const FIRST_TOP: ScreenTop = { bar: 24, notch: 0 };

export function App() {
  const t = useMessages();
  const language = useLanguage();
  const spaces = useSpaces();
  const voiceEvent = useRef<((event: StoredEvent) => void) | null>(null);
  const voiceLive = useRef<((event: LiveEvent) => void) | null>(null);
  const { client, connection, state } = useConversation({
    onEvent: (event) => {
      spaces.onEvent(event);
      voiceEvent.current?.(event);
    },
    onLive: (event, it) => {
      if (event.type === 'open-settings') void showSettings().catch(() => undefined);
      voiceLive.current?.(event);
      spaces.onLive(event, it);
    },
  });
  spaces.follow(client, state);
  const [unsent, setUnsent] = useState<Unsent | null>(null);
  const exchangeBox = useRef<HTMLElement>(null);
  const [signIn, setSignIn] = useState<{ client: SignInClient; state: SignInState } | null>(null);
  const onSignInState = useCallback(
    (next: SignInState) =>
      setSignIn((now) => (now && next.state !== 'signed-in' ? { client: now.client, state: next } : null)),
    [],
  );

  const [onboarding, setOnboarding] = useState<SetupView | null>(null);
  const [setupRead, setSetupRead] = useState<{ auth: SetupView['auth'] } | null>(null);

  useEffect(() => {
    if (!connection) return;
    let stopped = false;
    const setup = new SetupClient(connection);
    void (async () => {
      for (let attempt = 0; attempt < SIGN_IN_CHECKS && !stopped; attempt++) {
        try {
          const found = await setup.read();
          if (stopped) return;
          if (found && !found.onboarded) setOnboarding(found);
          setSetupRead({ auth: found?.auth ?? 'subscription' });
          return;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 2_000));
        }
      }
      if (!stopped) setSetupRead({ auth: 'subscription' });
    })();
    return () => {
      stopped = true;
    };
  }, [connection]);

  const signInNeeded = setupRead !== null && onboarding === null && setupRead.auth === 'subscription';
  useEffect(() => {
    if (!connection || !signInNeeded) return;
    let stopped = false;
    const signing = new SignInClient(connection);
    void (async () => {
      for (let attempt = 0; attempt < SIGN_IN_CHECKS && !stopped; attempt++) {
        try {
          const found = await signing.status();
          if (!stopped && found && found.state !== 'signed-in') setSignIn({ client: signing, state: found });
          return;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 2_000));
        }
      }
    })();
    return () => {
      stopped = true;
    };
  }, [connection, signInNeeded]);

  useEffect(() => {
    document.title = t.panelTitle;
  }, [t]);

  const exchange = useMemo(() => recentExchanges(state).items, [state]);
  const last = exchange.at(-1);
  const lastText = last?.kind === 'assistant' ? last.parts.filter((part) => part.type === 'text').length : 0;
  const [goneSnippets, setGoneSnippets] = useState<ReadonlySet<string>>(() => new Set());
  const snippets = useMemo(
    () => latestSnippets(state).filter((snippet) => !goneSnippets.has(snippet.key)),
    [state, goneSnippets],
  );
  const snippetGone = useCallback((key: string) => setGoneSnippets((was) => new Set(was).add(key)), []);
  const said = useMemo(
    () => exchange.filter((item): item is Exclude<Item, { kind: 'notice' }> => item.kind !== 'notice'),
    [exchange],
  );
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const notices = useMemo(
    () => outsideNotices(state).filter((notice) => !dismissed.has(notice.id)),
    [state, dismissed],
  );
  const dismiss = useCallback((id: string) => setDismissed((was) => new Set(was).add(id)), []);

  const deliver = async (pending: Unsent) => {
    if (!client) return;
    setUnsent(pending);
    try {
      await client.send(pending.text, pending.key, { looking: pending.looking });
      setUnsent(null);
    } catch {}
  };

  const busy = state.turnId !== null;
  const orb = orbState(state, client !== null);
  const sheet = onboarding !== null || signIn !== null;
  const voice = useVoice({ enabled: setupRead !== null && !sheet, client, connection, language, words: t });
  voiceEvent.current = voice.onEvent;
  voiceLive.current = voice.onLive;

  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [typeBox] = useState(createInputController);
  useEffect(() => {
    if (!open) return;
    typeBox.focus();
    void focusPanel()
      .then(() => typeBox.focus())
      .catch(() => undefined);
  }, [open, typeBox]);
  const closeCard = () => {
    setOpen(false);
    void releasePanel().catch(() => undefined);
  };
  const hearing = voice.hearing;
  const sendTyped = (value: string) => {
    const text = typedText(value, hearing);
    if (!text || !client) return;
    setDraft('');
    void looking().then((seen) => deliver({ text, key: crypto.randomUUID(), looking: seen }));
  };
  const talking = voice.talking || hearing !== null;
  const shown = useLinger(open, CLOSE_MS);
  const line = useHeld(
    notchLine({ hearing, saying: voice.saying, pace: voice.pace, orb, items: exchange, reacted: voice.reacted }),
    LINE_HOLD_MS,
  );
  const lastSpoken = useRef<Spoken | null>(null);
  const spoken = useMemo(() => spokenIn(exchange, voice.saying, lastSpoken.current), [exchange, voice.saying]);
  useEffect(() => {
    if (spoken) lastSpoken.current = spoken;
  }, [spoken]);
  const reached = useRef(new Map<string, number>());
  useEffect(() => {
    if (!spoken) return;
    reached.current.set(spoken.id, Math.max(reached.current.get(spoken.id) ?? 0, spoken.end));
    for (const id of reached.current.keys()) if (!exchange.some((item) => item.id === id)) reached.current.delete(id);
  }, [spoken, exchange]);
  const readSoFarNow = useMemo(
    () => readSoFar(exchange, voice.reading, reached.current, spoken),
    [exchange, voice.reading, spoken],
  );
  /* oxlint-disable jarvish/no-comments */
  // scrollIntoView would also scroll the panel's page while the window is still smaller than the card that just
  // grew, which cut off the card's top left until the next scroll.
  /* oxlint-enable jarvish/no-comments */
  const scrolledOnce = useRef(false);
  const atFoot = useRef(true);
  const lastTop = useRef(0);
  useEffect(() => {
    const box = exchangeBox.current;
    if (!box) {
      scrolledOnce.current = false;
      atFoot.current = true;
      lastTop.current = 0;
      return;
    }
    if (atFoot.current || !scrolledOnce.current || last?.kind === 'user') {
      const smooth = scrolledOnce.current && !matchMedia('(prefers-reduced-motion: reduce)').matches;
      box.scrollTo({ top: box.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
      atFoot.current = true;
    }
    scrolledOnce.current = true;
    markEdges(box);
  }, [shown, exchange.length, lastText, last, voice.reading]);
  const follow = useCallback(() => {
    const box = exchangeBox.current;
    if (!box || !scrolledOnce.current || !atFoot.current) return;
    if (box.scrollHeight - box.clientHeight - box.scrollTop < 1) return;
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    box.scrollTo({ top: box.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    markEdges(box);
  }, []);
  const onExchangeScroll = (event: UIEvent<HTMLElement>) => {
    const box = event.currentTarget;
    const top = box.scrollTop;
    if (box.scrollHeight - box.clientHeight - top < FOOT_SLACK) atFoot.current = true;
    else if (top < lastTop.current - 1) atFoot.current = false;
    lastTop.current = top;
    markEdges(box);
  };

  const closeElsewhere = useRef<() => void>(() => undefined);
  closeElsewhere.current = () => {
    if (!open || sheet) return;
    setOpen(false);
  };
  useEffect(() => {
    const stop = listen(EVENTS.elsewhere, () => closeElsewhere.current());
    return () => void stop.then((unlisten) => unlisten()).catch(() => undefined);
  }, []);
  const openFromAnywhere = open
    ? undefined
    : (event: MouseEvent<HTMLDivElement>) => {
        if (opensOnClick(open, event.target instanceof Element ? event.target : null)) setOpen(true);
      };

  const stage = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState<ScreenTop>(FIRST_TOP);
  useLayoutEffect(() => {
    if (sheet) {
      void placePanel('screen', 0, 0).catch(() => undefined);
      return;
    }
    const element = stage.current;
    if (!element) return;
    let placed = '';
    let frame = 0;
    const place = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const box = element.getBoundingClientRect();
        const card = element.querySelector<HTMLElement>('.notch[data-open]');
        const shape = card?.getBoundingClientRect();
        const glass =
          card && shape
            ? glassPane(
                { x: shape.left - box.left, y: shape.top - box.top, width: shape.width, height: shape.height },
                card.querySelector('.notch-bar-row')?.getBoundingClientRect().height ?? 0,
                Number.parseFloat(getComputedStyle(card).getPropertyValue('--notch-radius')),
              )
            : null;
        const key = `${Math.ceil(box.width)}x${Math.ceil(box.height)} ${JSON.stringify(glass)}`;
        if (key === placed) return;
        placed = key;
        placePanel('notch', Math.ceil(box.width), Math.ceil(box.height), glass).then(
          (now) =>
            setTop((was) =>
              was.bar === now.bar && was.notch === now.notch && Boolean(was.glass) === Boolean(now.glass) ? was : now,
            ),
          () => undefined,
        );
      });
    };
    const watch = new ResizeObserver(place);
    watch.observe(element);
    place();
    const moved = listen(EVENTS.displayMoved, () => {
      placed = '';
      place();
    });
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
      void moved.then((unlisten) => unlisten()).catch(() => undefined);
    };
  }, [sheet]);

  if (onboarding && connection) {
    return (
      <Onboarding
        connection={connection}
        setup={onboarding}
        onDone={async () => {
          const now = await new SetupClient(connection).read().catch(() => null);
          setSetupRead({ auth: now?.auth ?? 'subscription' });
          setOnboarding(null);
        }}
      />
    );
  }

  if (signIn) {
    return <SignIn client={signIn.client} state={signIn.state} onState={onSignInState} />;
  }

  const underNotch: StackItem[] = [
    ...notices.map((notice) => ({
      key: `notice-${notice.id}`,
      node: (
        <SwipeAway onAway={() => dismiss(notice.id)}>
          <NoticeCard
            kind={notice.notice}
            message={notice.message}
            url={notice.url}
            onDismiss={() => dismiss(notice.id)}
          />
        </SwipeAway>
      ),
    })),
    ...(unsent && !busy
      ? [
          {
            key: `unsent-${unsent.key}`,
            node: (
              <section className="notice notice-failed unsent">
                <AlertCircle size={14} aria-hidden />
                <p>{t.unsentNote}</p>
                <Button
                  type="button"
                  className="icon-button"
                  aria-label={t.sendAgain}
                  title={t.sendAgain}
                  onClick={() => deliver(unsent)}
                >
                  <RotateCw size={14} aria-hidden />
                </Button>
              </section>
            ),
          },
        ]
      : []),
    ...snippets.map((snippet) => ({
      key: `snippet-${snippet.key}`,
      node: (
        <SwipeAway onAway={() => snippetGone(snippet.key)}>
          <SnippetCard text={snippet.text} t={t} onCopied={() => snippetGone(snippet.key)} />
        </SwipeAway>
      ),
    })),
  ];

  const signal = signalOf({
    connected: client !== null,
    orb,
    voice: voice.state,
    muted: voice.muted,
    hearing: talking,
    heard: voice.heard,
    speaking: voice.speaking,
    reacted: voice.reacted,
  });

  const cutout = top.notch > 0;
  const controls = (
    <NotchControls voice={voice} t={t}>
      {shown && state.context ? (
        <ContextMeter context={state.context} onOpen={() => void openContext(t.contextTitle).catch(() => undefined)} />
      ) : null}
    </NotchControls>
  );

  return (
    <div ref={stage} className="notch-stage">
      <div
        className="notch-frame"
        data-glass={top.glass ? '' : undefined}
        data-closed={open ? undefined : ''}
        style={{ '--bar': `${top.bar}px`, '--cutout': `${top.notch}px` } as CSSProperties}
        onClick={openFromAnywhere}
      >
        <main
          className="notch"
          data-open={shown ? '' : undefined}
          data-closing={shown && !open ? '' : undefined}
          data-cutout={cutout ? '' : undefined}
          data-line={line ? '' : undefined}
          data-state={orb}
        >
          <div className="notch-bar-row">
            <button
              type="button"
              className="notch-toggle"
              aria-expanded={open}
              aria-label={open ? t.notchClose : t.notchOpen}
              onClick={(event) => {
                if (!open) return;
                event.stopPropagation();
                closeCard();
              }}
            >
              <NotchSignal
                state={signal}
                level={voice.level}
                label={signalLabel(t, signal, voice)}
                into={voice.into.kind}
              />
              {!cutout && !shown && line ? <LineOfTalk line={line} /> : null}
            </button>
            {cutout ? <span className="notch-cutout" aria-hidden /> : null}
            {cutout ? (
              <div className="notch-side">
                {!shown && line ? <LineOfTalk line={line} /> : null}
                {controls}
              </div>
            ) : (
              controls
            )}
          </div>
          {shown ? (
            <div
              className="notch-card"
              onClick={(event) => {
                const target = event.target instanceof Element ? event.target : null;
                if (refocusesOnClick(target, window.getSelection()?.toString() ?? '')) typeBox.focus();
              }}
            >
              <section
                ref={exchangeBox}
                className="exchange"
                aria-live="polite"
                aria-label={t.exchangeLabel}
                data-reading={spoken ? '' : undefined}
                onScroll={onExchangeScroll}
              >
                {said.length === 0 ? (
                  <Listening label={t.exchangeEmpty} />
                ) : (
                  said.map((item) => (
                    <ExchangeItem
                      key={item.id}
                      item={item}
                      spoken={spoken?.id === item.id ? spoken : null}
                      readTo={readSoFarNow.get(item.id)}
                      pace={voice.pace}
                      onGrow={follow}
                    />
                  ))
                )}
              </section>
              <Textarea
                className="type-box"
                controller={typeBox}
                aria-label={hearing === null ? t.typeLabel : t.hearingLabel}
                data-hearing={hearing === null ? undefined : ''}
                readOnly={hearing !== null}
                value={inTypeBox(draft, hearing)}
                onValueChange={(value) => {
                  if (startsTyping(draft, value)) void client?.warm().catch(() => undefined);
                  setDraft(value);
                }}
                autoResize
                rows={1}
                submitShortcut="enter"
                onSubmit={sendTyped}
                onKeyDown={(event) => {
                  if (!closesOnKey(event.key, event.nativeEvent.isComposing || event.keyCode === 229)) return;
                  event.preventDefault();
                  closeCard();
                }}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                enterKeyHint="send"
              />
            </div>
          ) : null}
        </main>
        <span className="notch-ear" data-side="left" aria-hidden />
        <span className="notch-ear" data-side="right" aria-hidden />
      </div>
      {underNotch.length > 0 ? <CardStack items={underNotch} /> : null}
    </div>
  );
}

function signalLabel(t: Messages, signal: SignalState, voice: Voice): string {
  const said = signalWords(t, signal, voice);
  const into = intoLabel(t, voice.into);
  return into ? `${said}. ${into}` : said;
}

function intoLabel(t: Messages, into: Destination): string | null {
  if (into.kind === 'field') return t.dictationInto(into.app);
  if (into.kind === 'secure') return t.dictationSecure(into.app);
  return null;
}

function signalWords(t: Messages, signal: SignalState, voice: Voice): string {
  const note = voice.note ? ` ${t[voice.note] as string}` : '';
  switch (signal) {
    case 'offline':
      return t.orbOffline;
    case 'starting':
      return voice.state === 'preparing' ? t.notchVoicePreparing(voice.progress) : t.notchVoiceJoining;
    case 'deaf':
      return (
        (voice.state === 'denied'
          ? t.notchMicDenied
          : voice.state === 'unsupported'
            ? t.notchVoiceUnsupported
            : t.notchVoiceAway) + note
      );
    case 'muted':
      return t.signalMuted;
    case 'listening':
      return t.orbIdle + note;
    case 'hearing':
      return t.hearingLabel;
    case 'heard':
      return t.signalHeard;
    case 'reacted':
      return t.signalReacted;
    case 'thinking':
      return t.orbThinking;
    case 'working':
      return t.orbWorking;
    case 'answering':
      return t.orbAnswering;
    case 'waiting':
      return t.orbWaiting;
  }
}

const CLOSE_MS = 220;

const FOOT_SLACK = 24;

function markEdges(box: HTMLElement) {
  box.toggleAttribute('data-more-above', box.scrollTop > 1);
  box.toggleAttribute('data-more-below', box.scrollHeight - box.clientHeight - box.scrollTop > 1);
}

function useHeld(line: NotchLine | null, ms: number): NotchLine | null {
  const [held, setHeld] = useState<NotchLine | null>(line);
  const who = line?.who;
  const text = line?.text;
  const reaction = line?.reaction;
  useEffect(() => {
    if (who !== undefined && text !== undefined) {
      setHeld((was) =>
        was?.who === who && was.text === text && was.reaction === reaction
          ? was
          : { who, text, active: false, ...(reaction ? { reaction } : {}) },
      );
      return;
    }
    const timer = setTimeout(() => setHeld(null), ms);
    return () => clearTimeout(timer);
  }, [who, text, reaction, ms]);
  return line ?? held;
}

export function LineOfTalk({ line }: { line: NotchLine }) {
  const box = useRef<HTMLSpanElement>(null);
  const pace = line.pace;
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const words = element.firstElementChild as HTMLElement | null;
    if (!words) return;
    for (const running of words.getAnimations()) if (running.id === CAPTION) running.cancel();
    const width = element.clientWidth;
    const length = words.scrollWidth;
    const overflow = length > width + 1;
    const caption = overflow && pace !== undefined;
    element.toggleAttribute('data-overflow', overflow && !caption);
    element.toggleAttribute('data-caption', caption);
    if (!caption) return;
    const shifts = captionFrames(width, length, pace.from, pace.to);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      words.style.transform = `translateX(${captionShift(width, length, (pace.from + pace.to) / 2)}px)`;
      return () => {
        words.style.transform = '';
      };
    }
    const sliding = words.animate(
      shifts.map((shift) => ({ transform: `translateX(${shift}px)` })),
      { id: CAPTION, duration: Math.max(1, pace.ms), easing: 'linear', fill: 'forwards' },
    );
    sliding.currentTime = Math.min(Math.max(0, performance.now() - pace.at), pace.ms);
    return () => sliding.cancel();
  }, [line.text, line.active, pace]);
  return (
    <span ref={box} className="notch-line" data-who={line.who} data-active={line.active ? '' : undefined} aria-hidden>
      <span key={line.who === 'jarvis' ? `jarvis ${line.text}` : 'owner'} className="notch-line-words">
        {line.text}
        {line.reaction ? <span className="notch-line-reaction">{line.reaction}</span> : null}
      </span>
    </span>
  );
}

const CAPTION = 'caption';

function IntoMark({ t, into }: { t: Messages; into: Destination }) {
  const label = intoLabel(t, into);
  if (!label) return null;
  return (
    <span className="notch-into" data-into={into.kind} role="img" aria-label={label} title={label}>
      {into.kind === 'secure' ? <Lock size={15} aria-hidden /> : <TextCursorInput size={16} aria-hidden />}
    </span>
  );
}

function NotchControls({ voice, t, children }: { voice: VoiceControls & Voice; t: Messages; children?: ReactNode }) {
  return (
    <div className="notch-controls">
      <IntoMark t={t} into={voice.into} />
      <button
        type="button"
        className="notch-control"
        aria-pressed={voice.muted}
        aria-label={voice.muted ? t.unmute : t.mute}
        title={voice.muted ? t.unmute : t.mute}
        data-muted={voice.muted ? '' : undefined}
        onClick={(event) => {
          event.stopPropagation();
          voice.setMuted(!voice.muted);
        }}
      >
        {voice.muted ? <MicOff size={17} aria-hidden /> : <Mic size={17} aria-hidden />}
      </button>
      {children}
    </div>
  );
}

export function ExchangeItem({
  item,
  spoken,
  readTo,
  pace = null,
  onGrow,
}: {
  item: Exclude<Item, { kind: 'notice' }>;
  spoken: Spoken | null;
  readTo?: number | undefined;
  pace?: Pace | null;
  onGrow?: () => void;
}) {
  switch (item.kind) {
    case 'user':
      return item.reaction ? (
        <p className="said said-owner" data-reacted="">
          {item.text}
          <span className="said-reaction">{item.reaction}</span>
        </p>
      ) : (
        <p className="said said-owner">{item.text}</p>
      );
    case 'assistant': {
      const text = answerText(item);
      const pieces = textPieces(text);
      if (readTo !== undefined) {
        const now = spoken && spoken.end > spoken.start ? spoken : null;
        const beforeEnd = now ? readTo : text.slice(0, readTo).trimEnd().length;
        if (beforeEnd === 0 && !now) return null;
        return (
          <div className="said said-jarvis" data-unfolding="">
            <p>
              <LinkedText pieces={piecesIn(pieces, 0, beforeEnd)} />
              {now ? (
                <Unfolding
                  key={`${now.start}`}
                  pieces={pieces}
                  start={now.start}
                  end={now.end}
                  pace={pace}
                  onGrow={onGrow}
                />
              ) : null}
            </p>
          </div>
        );
      }
      if (!text) return null;
      return (
        <div className={`said said-jarvis${item.failed ? ' said-failed' : ''}`}>
          {text && spoken ? (
            <p>
              <LinkedText pieces={piecesIn(pieces, 0, spoken.start)} />
              <span className="said-now">
                <LinkedText pieces={piecesIn(pieces, spoken.start, spoken.end)} />
              </span>
              <LinkedText pieces={piecesIn(pieces, spoken.end, text.length)} />
            </p>
          ) : text ? (
            <p>
              <LinkedText pieces={pieces} />
            </p>
          ) : null}
        </div>
      );
    }
  }
}

function Unfolding({
  pieces,
  start,
  end,
  pace,
  onGrow,
}: {
  pieces: TextPiece[];
  start: number;
  end: number;
  pace: Pace | null;
  onGrow?: (() => void) | undefined;
}) {
  const sentence = useMemo(() => shownText(piecesIn(pieces, start, end)), [pieces, start, end]);
  const [count, setCount] = useState(() => unfolded(sentence, pace, performance.now()));
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const now = performance.now();
      setCount((shown) => Math.max(shown, unfolded(sentence, pace, now)));
      if (pace && now < pace.at + pace.ms) frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [sentence, pace]);
  useLayoutEffect(() => onGrow?.(), [count, onGrow]);
  return (
    <span className="said-now">
      <LinkedText pieces={piecesIn(pieces, start, Math.min(end, writtenAfter(pieces, start, count)))} />
    </span>
  );
}
