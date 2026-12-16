import { EVENTS } from '@meow/shared/desktop.ts';
import { type Looking, LOOKING_AT_NOTHING } from '@meow/shared/edge-card.ts';
import { type SentImage, thumbUrl } from '@meow/shared/images.ts';
import { listen } from '@tauri-apps/api/event';
import { Button } from '@ui-sdk/react/button';
import { createInputController, Textarea } from '@ui-sdk/react/textarea';
import { AlertCircle, ImagePlus, Lock, Mic, MicOff, RotateCw, TextCursorInput, X } from 'lucide-react';
import {
  type CSSProperties,
  type DragEvent,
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

import type { LiveEvent } from '../../server/events.ts';
import { CardStack, type StackItem } from './CardStack.tsx';
import { type Item, latestReply, orbState, outsideNotices, recentExchanges } from './conversation.ts';
import type { Destination } from './dictation.ts';
import { frameFetcher } from './frame-bridge.ts';
import { type Messages, settingChanged, useLanguage, useMessages } from './i18n/index.ts';
import { type Attached, carriesFiles, imageFiles, readImages, roomFor, withAttached } from './images.ts';
import { answerText, LINE_HOLD_MS, type NotchLine, notchLine } from './notch-line.ts';
import { glassPane, opensOnClick, signalOf, type SignalState } from './notch.ts';
import { NotchSignal } from './Notch.tsx';
import { NoticeCard } from './NoticeCard.tsx';
import { Onboarding } from './Onboarding.tsx';
import { ReplyCard, type ReplyFrames, ReplyParts } from './ReplyCard.tsx';
import { settingsChanged } from './settings.ts';
import { SignIn } from './SignIn.tsx';
import { ContextMeter } from './StatusBar.tsx';
import { SwipeAway } from './SwipeAway.tsx';
import { closesOnKey, dropsLastImage, inTypeBox, refocusesOnClick, startsTyping, typedText } from './type-box.ts';
import { useConversation } from './use-conversation.ts';
import { useLinger } from './use-linger.ts';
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
  images: readonly SentImage[];
}

const DRAG_GONE_MS = 200;

const SIGN_IN_CHECKS = 5;

const FIRST_TOP: ScreenTop = { bar: 24, notch: 0 };

const REPLY_IN_SIGHT = '.swipe-away > .reply';
const FOLLOW_MS = 260;

export function App() {
  const t = useMessages();
  const language = useLanguage();
  const voiceEvent = useRef<((event: StoredEvent) => void) | null>(null);
  const voiceLive = useRef<((event: LiveEvent) => void) | null>(null);
  const { client, connection, state } = useConversation({
    onEvent: (event) => voiceEvent.current?.(event),
    onLive: (event) => {
      if (event.type === 'open-settings') void showSettings().catch(() => undefined);
      else if (event.type === 'setting' && connection) void settingChanged(connection);
      else if (event.type === 'extensions') settingsChanged();
      voiceLive.current?.(event);
    },
  });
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
  const reply = useMemo(() => latestReply(state), [state]);
  const [goneReply, setGoneReply] = useState<string | null>(null);
  const said = useMemo(
    () => exchange.filter((item): item is Exclude<Item, { kind: 'notice' }> => item.kind !== 'notice'),
    [exchange],
  );
  const latestAnswerId = said.findLast((item) => item.kind === 'assistant')?.id ?? null;
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const notices = useMemo(
    () => outsideNotices(state).filter((notice) => !dismissed.has(notice.id)),
    [state, dismissed],
  );
  const dismiss = useCallback((id: string) => setDismissed((was) => new Set(was).add(id)), []);

  const [attached, setAttached] = useState<readonly Attached[]>([]);
  const attachedNow = useRef(attached);
  attachedNow.current = attached;
  const [reading, setReading] = useState(0);
  const readingNow = useRef(0);
  const allRead = useRef<Promise<void>>(Promise.resolve());
  const attach = (files: readonly File[]) => {
    const images = imageFiles(files).slice(0, roomFor(attachedNow.current) - readingNow.current);
    if (images.length <= 0) return;
    readingNow.current += images.length;
    setReading(readingNow.current);
    allRead.current = allRead.current.then(async () => {
      const read = await readImages(images, roomFor(attachedNow.current)).catch(() => []);
      attachedNow.current = withAttached(attachedNow.current, read);
      setAttached(attachedNow.current);
      readingNow.current -= images.length;
      setReading(readingNow.current);
    });
  };
  const keepAttached = (images: readonly Attached[]) => {
    attachedNow.current = images;
    setAttached(images);
  };
  const takeAttached = () =>
    allRead.current.then(() => {
      const images = attachedNow.current;
      if (images.length > 0) keepAttached([]);
      return images;
    });
  const giveBack = (images: readonly SentImage[]) => {
    const back = images.filter((image): image is Attached => 'key' in image);
    if (back.length > 0) keepAttached(withAttached(back, attachedNow.current));
  };

  const deliver = async (pending: Unsent) => {
    if (!client) return;
    setUnsent(pending);
    try {
      await client.send(pending.text, pending.key, { looking: pending.looking, images: pending.images });
      setUnsent(null);
    } catch {}
  };

  const busy = state.turnId !== null;
  const frames = useMemo<ReplyFrames | null>(
    () =>
      client
        ? {
            load: (frameId) => client.frame(frameId),
            fetch: frameFetcher(client),
            say: (text) =>
              void client.send(text, crypto.randomUUID(), { looking: LOOKING_AT_NOTHING }).catch(() => undefined),
          }
        : null,
    [client],
  );
  const orb = orbState(state, client !== null);
  const sheet = onboarding !== null || signIn !== null;
  const voice = useVoice({
    enabled: setupRead !== null && !sheet,
    client,
    connection,
    language,
    onUnsent: (text, seen, images) => setUnsent({ text, key: crypto.randomUUID(), looking: seen, images }),
    images: takeAttached,
    onImagesBack: giveBack,
  });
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
    const text = typedText(value, hearing, attachedNow.current.length + readingNow.current);
    if (text === null || !client) return;
    setDraft('');
    void takeAttached().then(async (images) => {
      if (text === '' && images.length === 0) return;
      await deliver({ text, key: crypto.randomUUID(), looking: await looking(), images });
    });
  };
  const [carrying, setCarrying] = useState(false);
  useEffect(() => {
    const stop = listen<boolean>(EVENTS.carrying, ({ payload }) => setCarrying(payload));
    return () => void stop.then((unlisten) => unlisten()).catch(() => undefined);
  }, []);
  const [dropping, setDropping] = useState(false);
  const dragOpened = useRef(false);
  const dragGone = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(dragGone.current), []);
  const endDrag = (dropped: boolean) => {
    clearTimeout(dragGone.current);
    setDropping(false);
    if (dragOpened.current && !dropped) closeCard();
    dragOpened.current = false;
  };
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setDropping(true);
    if (!open && !sheet) {
      dragOpened.current = true;
      setOpen(true);
    }
    clearTimeout(dragGone.current);
    dragGone.current = setTimeout(() => endDrag(false), DRAG_GONE_MS);
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    endDrag(true);
    attach([...event.dataTransfer.files]);
  };
  useEffect(() => {
    const hold = (event: globalThis.DragEvent) => {
      if (event.dataTransfer && carriesFiles(event.dataTransfer)) event.preventDefault();
    };
    document.addEventListener('dragover', hold);
    document.addEventListener('drop', hold);
    return () => {
      document.removeEventListener('dragover', hold);
      document.removeEventListener('drop', hold);
    };
  }, []);
  const talking = voice.talking || hearing !== null;
  const shown = useLinger(open, CLOSE_MS);
  const line = useHeld(notchLine({ hearing, orb, items: exchange, reacted: voice.reacted }), LINE_HOLD_MS);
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
  }, [shown, exchange.length, lastText, last]);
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
    let following = 0;
    const place = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (performance.now() < following) place();
        const box = element.getBoundingClientRect();
        const within = (shape: DOMRect) => ({
          x: shape.left - box.left,
          y: shape.top - box.top,
          width: shape.width,
          height: shape.height,
        });
        const replyPane = (shown: HTMLElement) => {
          const alpha =
            Number.parseFloat(getComputedStyle(shown).opacity) *
            Number.parseFloat(getComputedStyle(shown.parentElement ?? shown).opacity);
          if (!(alpha > 0.01)) return null;
          const pane = glassPane(
            within(shown.getBoundingClientRect()),
            0,
            Number.parseFloat(getComputedStyle(shown).borderTopLeftRadius),
          );
          return pane && { ...pane, alpha: Math.round(alpha * 100) / 100 };
        };
        const card = element.querySelector<HTMLElement>('.notch[data-open]');
        const reply = element.querySelector<HTMLElement>(REPLY_IN_SIGHT);
        const glass = {
          notch: card
            ? glassPane(
                within(card.getBoundingClientRect()),
                card.querySelector('.notch-bar-row')?.getBoundingClientRect().height ?? 0,
                Number.parseFloat(getComputedStyle(card).getPropertyValue('--notch-radius')),
              )
            : null,
          reply: reply ? replyPane(reply) : null,
        };
        const key = `${Math.ceil(box.width)}x${Math.ceil(box.height)} ${JSON.stringify(glass)}`;
        if (key === placed) return;
        placed = key;
        placePanel('notch', Math.ceil(box.width), Math.ceil(box.height), glass).then(
          (now) =>
            setTop((was) =>
              was.bar === now.bar &&
              was.notch === now.notch &&
              Boolean(was.glass) === Boolean(now.glass) &&
              Boolean(was.replyGlass) === Boolean(now.replyGlass)
                ? was
                : now,
            ),
          () => undefined,
        );
      });
    };
    const watch = new ResizeObserver(place);
    watch.observe(element);
    const follow = () => {
      following = performance.now() + FOLLOW_MS;
      place();
    };
    const touchesReply = (nodes: NodeList) =>
      [...nodes].some(
        (node) =>
          node instanceof Element && (node.matches('.swipe-away, .reply') || node.querySelector('.reply') !== null),
      );
    const swiped = new MutationObserver((changes) => {
      if (
        changes.some((change) =>
          change.type === 'childList'
            ? touchesReply(change.addedNodes) || touchesReply(change.removedNodes)
            : change.target instanceof Element && change.target.matches('.swipe-away'),
        )
      )
        follow();
    });
    swiped.observe(element, { subtree: true, childList: true, attributeFilter: ['style', 'data-phase'] });
    element.addEventListener('animationend', place);
    element.addEventListener('transitionend', place);
    place();
    const moved = listen(EVENTS.displayMoved, () => {
      placed = '';
      place();
    });
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
      swiped.disconnect();
      element.removeEventListener('animationend', place);
      element.removeEventListener('transitionend', place);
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
  ];

  const signal = signalOf({
    connected: client !== null,
    orb,
    voice: voice.state,
    muted: voice.muted,
    hearing: talking,
    heard: voice.heard,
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
    <div
      ref={stage}
      className="notch-stage"
      data-reply-glass={top.replyGlass ? '' : undefined}
      onDragEnter={onDragOver}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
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
                onScroll={onExchangeScroll}
              >
                {said.length === 0 ? (
                  <Listening label={t.exchangeEmpty} />
                ) : (
                  said.map((item) => (
                    <ExchangeItem
                      key={item.id}
                      item={item}
                      frames={frames}
                      framesWait={item.kind === 'assistant' && item.id !== latestAnswerId}
                    />
                  ))
                )}
              </section>
              {attached.length + reading > 0 ? (
                <ul className="attached" aria-label={t.attachedLabel}>
                  {attached.map((image) => (
                    <li key={image.key} className="attached-image">
                      <img src={image.preview} alt="" />
                      <button
                        type="button"
                        className="attached-remove"
                        aria-label={t.removeImage}
                        title={t.removeImage}
                        onClick={(event) => {
                          event.stopPropagation();
                          setAttached((now) => now.filter((one) => one.key !== image.key));
                          typeBox.focus();
                        }}
                      >
                        <X size={11} aria-hidden />
                      </button>
                    </li>
                  ))}
                  {Array.from({ length: reading }, (_, index) => (
                    <li key={`reading-${index}`} className="attached-image attached-reading" aria-hidden />
                  ))}
                </ul>
              ) : null}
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
                onPaste={(event) => {
                  if (imageFiles([...event.clipboardData.files]).length === 0) return;
                  event.preventDefault();
                  attach([...event.clipboardData.files]);
                }}
                onKeyDown={(event) => {
                  if (dropsLastImage(event.key, draft, attached.length)) {
                    event.preventDefault();
                    setAttached((now) => now.slice(0, -1));
                    return;
                  }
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
              {dropping ? (
                <div className="drop-here" aria-hidden>
                  <ImagePlus size={20} />
                </div>
              ) : null}
            </div>
          ) : null}
        </main>
        <span className="notch-ear" data-side="left" aria-hidden />
        <span className="notch-ear" data-side="right" aria-hidden />
      </div>
      {reply && !shown && reply.id !== goneReply ? (
        <SwipeAway key={reply.id} onAway={() => setGoneReply(reply.id)}>
          <ReplyCard
            reply={reply}
            answering={busy && reply.turnId === state.turnId}
            t={t}
            onOpen={() => setOpen(true)}
            frames={frames}
            onDismiss={() => setGoneReply(reply.id)}
          />
        </SwipeAway>
      ) : null}
      {underNotch.length > 0 ? <CardStack items={underNotch} /> : null}
      {carrying ? <div className="drop-zone" aria-hidden /> : null}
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
  const text = line?.text;
  const reaction = line?.reaction;
  useEffect(() => {
    if (text !== undefined) {
      setHeld((was) =>
        was?.text === text && was.reaction === reaction
          ? was
          : { text, active: false, ...(reaction ? { reaction } : {}) },
      );
      return;
    }
    const timer = setTimeout(() => setHeld(null), ms);
    return () => clearTimeout(timer);
  }, [text, reaction, ms]);
  return line ?? held;
}

export function LineOfTalk({ line }: { line: NotchLine }) {
  const box = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    const words = element?.firstElementChild;
    if (!element || !words) return;
    element.toggleAttribute('data-overflow', words.scrollWidth > element.clientWidth + 1);
  }, [line.text, line.active]);
  return (
    <span ref={box} className="notch-line" data-active={line.active ? '' : undefined} aria-hidden>
      <span className="notch-line-words">
        {line.text}
        {line.reaction ? <span className="notch-line-reaction">{line.reaction}</span> : null}
      </span>
    </span>
  );
}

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
  frames,
  framesWait = false,
}: {
  item: Exclude<Item, { kind: 'notice' }>;
  frames: ReplyFrames | null;
  framesWait?: boolean;
}) {
  const t = useMessages();
  switch (item.kind) {
    case 'user': {
      const words = item.reaction ? (
        <p className="said said-owner" data-reacted="">
          {item.text}
          <span className="said-reaction">{item.reaction}</span>
        </p>
      ) : item.text === '' ? null : (
        <p className="said said-owner">{item.text}</p>
      );
      if (!item.images?.length) return words;
      return (
        <>
          {words}
          <div className="said-images">
            {item.images.map((thumb, index) => (
              <img key={index} src={thumbUrl(thumb)} alt={t.sentImage} />
            ))}
          </div>
        </>
      );
    }
    case 'assistant':
      return item.parts.some((part) => part.type !== 'text') || answerText(item) ? (
        <div className={`said said-jarvis${item.failed ? ' said-failed' : ''}`}>
          <ReplyParts reply={item} t={t} frames={frames} framesWait={framesWait} />
        </div>
      ) : null;
  }
}
