// The Jarvis panel, shaped like a notch at the top centre of the screen, under the menu bar. The voice is always
// on, with no button to press (use-voice.ts), so the notch is all that shows while nothing is going on: a signal
// that moves with the voices. Talking, answering, asking or a notice never opens it: only the owner's click on the
// closed notch grows it down into a dark card of a fixed width with the conversation: the last exchange, and above
// it the exchanges before, rising and fading out as new words come in. The owner's words sit on a round fill, their
// newest at the foot as they are heard, so who said what shows at a glance. While Jarvis reads aloud, the sentence
// it is reading stands out, bolder and brighter, and the rest of the conversation steps back, in the card and on
// the closed notch's line alike, so where it is in its answer shows at a glance. A click on its top row, or turning to
// another app, closes it. The top row keeps the microphone's mute in reach, and how full
// the context is at its right end while the card is open; the speaking speed is picked in the settings window.
// Talking is the way in; beside it, a box at the card's foot takes what is easier typed or pasted, a link above
// all: the card takes the keys as it opens, so the owner types or pastes at once, Enter sends, Escape closes the
// card and hands the keys back to the app they were in (type-box.ts). UI pieces and visuals show in windows of their own, one per
// subject (Canvas.tsx), and what Jarvis asks the owner (a permission, its own question) in a window of its own at
// the screen's top right (AskWindow.tsx), not here: the panel, which is always there, opens the subjects' windows
// as Jarvis shows things (use-views.ts).
// Everything Claude Code's hooks raise (a permission, its own question, a block, an error, a sign-in) is
// drawn from ready-made parts at once; no AI is called to draw them.
import { listen } from '@tauri-apps/api/event';
import { Button } from '@ui-sdk/react/button';
import { createInputController, Textarea } from '@ui-sdk/react/textarea';
import { AlertCircle, Mic, MicOff, RotateCw } from 'lucide-react';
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

import { piecesIn, shownText, type TextPiece, textPieces, writtenAfter } from '../src/links.ts';
import type { LiveEvent } from '../wrapper/events.ts';
import { type Item, orbState, recentExchanges } from './conversation.ts';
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
import { ContextMeter } from './StatusBar.tsx';
import { closesOnKey, refocusesOnClick, startsTyping, typedText } from './type-box.ts';
import { useConversation } from './use-conversation.ts';
import { useViews } from './use-views.ts';
import { useVoice, type Voice, type VoiceControls } from './use-voice.ts';
import { Listening } from './VoiceMarks.tsx';
import {
  focusPanel,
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

/** How many times the app asks whether Claude Code is signed in before it goes on without knowing. */
const SIGN_IN_CHECKS = 5;

/** Before the screen says otherwise: a menu bar this tall, and no camera notch. */
const FIRST_TOP: ScreenTop = { bar: 24, notch: 0 };

export function App() {
  const t = useMessages();
  const language = useLanguage();
  const views = useViews();
  // The voice reads what Jarvis writes in the turns it started (use-voice.ts), from the same events.
  const voiceEvent = useRef<((event: StoredEvent) => void) | null>(null);
  const voiceLive = useRef<((event: LiveEvent) => void) | null>(null);
  // Jarvis asked for the settings window in the talk (settings_open). Only the panel opens it, once. The
  // subjects' windows are opened and closed here too (use-views.ts).
  const { client, connection, state } = useConversation({
    onEvent: (event) => {
      views.onEvent(event);
      voiceEvent.current?.(event);
    },
    onLive: (event, it) => {
      if (event.type === 'open-settings') void showSettings().catch(() => undefined);
      // Jarvis asked to mute: the microphone mutes once its reply has been read aloud (use-voice.ts).
      voiceLive.current?.(event);
      views.onLive(event, it);
    },
  });
  views.follow(client, state);
  // A send whose answer never came back. Sent again with the same key, so it never makes a second turn.
  const [unsent, setUnsent] = useState<{ text: string; key: string } | null>(null);
  const exchangeBox = useRef<HTMLElement>(null);
  // Whether Claude Code still needs signing in (the first start); null once there is nothing to do.
  const [signIn, setSignIn] = useState<{ client: SignInClient; state: SignInState } | null>(null);
  const onSignInState = useCallback(
    (next: SignInState) =>
      setSignIn((now) => (now && next.state !== 'signed-in' ? { client: now.client, state: next } : null)),
    [],
  );

  // The first-run steps, until the owner has gone through them (or left them for later). Known once the wrapper
  // answers; an older wrapper without them, or one that never answers, goes straight on to the panel.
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

  // Not knowing (an error) shows the panel: a sign-in Claude Code still needs is said there too. Asked only once
  // the first-run steps are behind, and only for the owner's own login: an API key needs no sign-in.
  const signInNeeded = setupRead !== null && onboarding === null && setupRead.auth === 'subscription';
  useEffect(() => {
    if (!connection || !signInNeeded) return;
    let stopped = false;
    const signing = new SignInClient(connection);
    void (async () => {
      // The wrapper may still be starting: look again a few times before giving up on knowing.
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

  const deliver = async (pending: { text: string; key: string }) => {
    if (!client) return;
    setUnsent(pending);
    try {
      await client.send(pending.text, pending.key);
      setUnsent(null);
    } catch {
      // It may or may not have arrived: keep the words and the key to send again.
    }
  };

  const busy = state.turnId !== null;
  const orb = orbState(state, client !== null);
  const sheet = onboarding !== null || signIn !== null;
  // The voice joins once the conversation shows, not during the first-run steps, where macOS is first asked for
  // the microphone.
  const voice = useVoice({ enabled: setupRead !== null && !sheet, client, connection, language, words: t });
  voiceEvent.current = voice.onEvent;
  voiceLive.current = voice.onLive;

  // The card opens only when the owner clicks the closed notch, and stays until they close it or turn to another
  // app: nothing Jarvis or the voice does opens it.
  const [open, setOpen] = useState(false);
  // What the owner types in the card's box; kept while the card is closed, so nothing typed is lost.
  const [draft, setDraft] = useState('');
  const [typeBox] = useState(createInputController);
  // Opening the card gives it the keys, so typing or pasting goes straight into the box.
  useEffect(() => {
    if (!open) return;
    typeBox.focus();
    void focusPanel()
      .then(() => typeBox.focus())
      .catch(() => undefined);
  }, [open, typeBox]);
  // The owner closed the card here (its top row, Escape): the app they were in comes back to the front.
  const closeCard = () => {
    setOpen(false);
    void releasePanel().catch(() => undefined);
  };
  const sendTyped = (value: string) => {
    const text = typedText(value);
    if (!text || !client) return;
    setDraft('');
    void deliver({ text, key: crypto.randomUUID() });
  };
  // The owner's words while they talk, until their turn is sent.
  const hearing = voice.hearing;
  // The owner talking, from the moment the listener hears them start, before their words are taken down.
  const talking = voice.talking || hearing !== null;
  // The card stays a moment after it closes, so it can fold back into the notch instead of vanishing.
  const shown = useLinger(open, CLOSE_MS);
  // What is being said now, on one line in the closed notch; it stays a little after the talk goes quiet.
  const line = useHeld(
    notchLine({ hearing, saying: voice.saying, pace: voice.pace, orb, items: exchange, reacted: voice.reacted }),
    LINE_HOLD_MS,
  );
  // Where the sentence being read aloud is in the card, looked for on from where the last one was found; only when
  // the sentence or the conversation changes, not on every render.
  const lastSpoken = useRef<Spoken | null>(null);
  const spoken = useMemo(() => spokenIn(exchange, voice.saying, lastSpoken.current), [exchange, voice.saying]);
  useEffect(() => {
    if (spoken) lastSpoken.current = spoken;
  }, [spoken]);
  // How far the voice has come in each answer, so between sentences the card still shows what was read. An answer
  // being read shows only that far (readSoFar): opened while Jarvis reads, the card shows the words being said, not
  // the whole answer written ahead of them.
  const reached = useRef(new Map<string, number>());
  useEffect(() => {
    if (!spoken) return;
    reached.current.set(spoken.id, Math.max(reached.current.get(spoken.id) ?? 0, spoken.end));
    for (const id of reached.current.keys()) if (!exchange.some((item) => item.id === id)) reached.current.delete(id);
  }, [spoken, exchange]);
  // `reached` is read as it stood after the last sentence.
  const readSoFarNow = useMemo(
    () => readSoFar(exchange, voice.reading, reached.current, spoken),
    [exchange, voice.reading, spoken],
  );
  // Follows the conversation as it comes in by scrolling it alone, smoothly, so what was said rises out of the
  // way and the conversation reads on. scrollIntoView would also scroll the panel's page while the window is still
  // smaller than the card that just grew, which cut off the card's top left until the next scroll. The first time
  // the card shows, it starts at its foot at once. Once the owner scrolls back to read what came before, it stays
  // where they are until they scroll down to the foot again or say something new.
  const scrolledOnce = useRef(false);
  const atFoot = useRef(true);
  // Only a scroll up lets go of the foot: the smooth scroll down to new words passes above the foot on its way,
  // and letting go there would stop the card following the rest of a reply as it streams in.
  const lastTop = useRef(0);
  useEffect(() => {
    const box = exchangeBox.current;
    if (!box) {
      scrolledOnce.current = false;
      atFoot.current = true;
      lastTop.current = 0;
      return;
    }
    if (atFoot.current || !scrolledOnce.current || last?.kind === 'user' || hearing) {
      const smooth = scrolledOnce.current && !matchMedia('(prefers-reduced-motion: reduce)').matches;
      box.scrollTo({ top: box.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
      atFoot.current = true;
    }
    scrolledOnce.current = true;
    markEdges(box);
  }, [shown, exchange.length, lastText, last, hearing, voice.reading]);
  // The answer being read grows word by word as it is said: the card follows it, as it follows new words.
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

  // Turning to another app (a click in it, or bringing it to the front: src-tauri/src/notch.rs) closes the open card
  // as a click on the notch would. A question's own window is apart and stays until it is answered.
  const closeElsewhere = useRef<() => void>(() => undefined);
  closeElsewhere.current = () => {
    if (!open || sheet) return;
    setOpen(false);
  };
  useEffect(() => {
    const stop = listen(ELSEWHERE, () => closeElsewhere.current());
    return () => void stop.then((unlisten) => unlisten()).catch(() => undefined);
  }, []);
  // Closed, the whole notch opens it, its ears too, but not the microphone, which only mutes (opensOnClick).
  const openFromAnywhere = open
    ? undefined
    : (event: MouseEvent<HTMLDivElement>) => {
        if (opensOnClick(open, event.target instanceof Element ? event.target : null)) setOpen(true);
      };

  // The window is sized to what shows, so nothing but the notch and its card is there to catch a click.
  const notch = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState<ScreenTop>(FIRST_TOP);
  useLayoutEffect(() => {
    if (sheet) {
      void placePanel('screen', 0, 0).catch(() => undefined);
      return;
    }
    const element = notch.current;
    if (!element) return;
    let placed = '';
    let frame = 0;
    const place = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const box = element.getBoundingClientRect();
        // The open card is glass under its black top row; the closed notch is only the black row.
        const card = element.querySelector<HTMLElement>('.notch[data-open]');
        const shape = card?.getBoundingClientRect();
        const glass =
          card && shape
            ? glassPane(
                { x: shape.left - box.left, y: shape.top - box.top, width: shape.width, height: shape.height },
                card.querySelector('.notch-bar-row')?.getBoundingClientRect().height ?? 0,
                // The corners' end size, not one caught midway through their change.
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
    // The owner turned to another display (src-tauri/src/notch.rs, follow_display): the notch goes there.
    const moved = listen(DISPLAY_MOVED, () => {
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
          // What the owner chose may have changed the way in: read it again before asking about a sign-in.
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

  // Under a camera notch the top row leaves the notch's width empty: the signal on its left, the microphone and
  // the context on its right. No state is said in words: the signal's motion says it. The settings window is
  // opened by asking Jarvis for it, so the notch has no button for it.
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
      ref={notch}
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
              // Closed, the click goes on to the whole notch, which opens it.
              if (!open) return;
              event.stopPropagation();
              closeCard();
            }}
          >
            <NotchSignal state={signal} level={voice.level} label={signalLabel(t, signal, voice)} />
            {/* Beside the signal, between it and the microphone, where no camera sits in the way. */}
            {!cutout && !shown && line ? <LineOfTalk line={line} /> : null}
          </button>
          {cutout ? <span className="notch-cutout" aria-hidden /> : null}
          {cutout ? (
            // Under a camera notch the camera fills the row's middle, so the line sits on its right, between the
            // camera and the microphone, in the same one row: the notch widens while something is being said.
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
              // A click on the conversation keeps the keys in the box, unless it chose words to copy.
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
              {exchange.length === 0 && !hearing ? (
                <Listening label={t.exchangeEmpty} />
              ) : (
                exchange.map((item) => (
                  <ExchangeItem
                    key={item.id}
                    item={item}
                    t={t}
                    spoken={spoken?.id === item.id ? spoken : null}
                    readTo={readSoFarNow.get(item.id)}
                    pace={voice.pace}
                    onGrow={follow}
                  />
                ))
              )}
              {/* The owner's words as they are heard, where theirs go once sent: at the foot, on their fill. */}
              {hearing ? (
                <p className="said said-owner said-hearing" aria-label={t.hearingLabel}>
                  {hearing}
                </p>
              ) : null}
            </section>
            {unsent && !busy ? (
              <div className="error unsent">
                <AlertCircle size={14} aria-label={t.unsentNote} />
                <Button
                  type="button"
                  className="icon-button"
                  aria-label={t.sendAgain}
                  title={t.sendAgain}
                  onClick={() => deliver(unsent)}
                >
                  <RotateCw size={14} aria-hidden />
                </Button>
              </div>
            ) : null}
            <Textarea
              className="type-box"
              controller={typeBox}
              aria-label={t.typeLabel}
              value={draft}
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
  );
}

/** The signal's state in words, for screen readers only: the notch shows none (Notch.tsx). */
function signalLabel(t: Messages, signal: SignalState, voice: Voice): string {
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

/** How long the card takes to fold back into the notch (the notch-fold animation in styles.css). */
const CLOSE_MS = 220;

/** What the app says when the owner turns to another app (src-tauri/src/main.rs). */
const ELSEWHERE = 'elsewhere';
/** What the panel hears when the owner turns to another display (src-tauri/src/main.rs, DISPLAY_MOVED). */
const DISPLAY_MOVED = 'display-moved';
/** How near the conversation's foot counts as at it, for following what comes in (CSS pixels). */
const FOOT_SLACK = 24;

/**
 * Marks which edges of the conversation have more beyond them, so only those fade (styles.css): the top once
 * there is something above to scroll back to, the foot once the owner has scrolled up from it.
 */
function markEdges(box: HTMLElement) {
  box.toggleAttribute('data-more-above', box.scrollTop > 1);
  box.toggleAttribute('data-more-below', box.scrollHeight - box.clientHeight - box.scrollTop > 1);
}

/**
 * The line of talk now, and for `ms` after it goes, the last one, so the notch does not flicker between words or
 * drop the answer the moment Jarvis stops reading.
 */
function useHeld(line: NotchLine | null, ms: number): NotchLine | null {
  const [held, setHeld] = useState<NotchLine | null>(line);
  const who = line?.who;
  const text = line?.text;
  const reaction = line?.reaction;
  useEffect(() => {
    if (who !== undefined && text !== undefined) {
      // Kept as quiet: once the talk stops, the line stays only to be read, not as what is said now. A reaction
      // stays with the words it answered.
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

/**
 * One line of what is being said, with no round fill under the owner's words (the open card has it). What is
 * being said now is bolder and brighter than a line kept from before or shown while Jarvis only writes. A line
 * that fits sits in the middle. One too long to fit shows, like a video's captions, the words being read at the
 * centre, sliding along as Jarvis reads them; otherwise its end, where the newest words are, fading out at its
 * start.
 */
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
      // No sliding: the middle of the part being read, held still.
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
      {/* A new speaker, or each of Jarvis's sentences, comes in fresh; the owner's words grow in place. */}
      <span key={line.who === 'jarvis' ? `jarvis ${line.text}` : 'owner'} className="notch-line-words">
        {line.text}
        {line.reaction ? <span className="notch-line-reaction">{line.reaction}</span> : null}
      </span>
    </span>
  );
}

/** The animation that slides a long line of talk along as it is read. */
const CAPTION = 'caption';

/** True while `on`, and for `ms` after it turns off, so what closes can animate away first. */
function useLinger(on: boolean, ms: number): boolean {
  const [lingering, setLingering] = useState(on);
  useEffect(() => {
    if (on) {
      setLingering(true);
      return;
    }
    const timer = setTimeout(() => setLingering(false), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on || lingering;
}

/**
 * The top row's right end: the microphone's mute, always there, and after it, at the very end, whatever the
 * panel adds (the context ring while the card is open). The speaking speed is picked in the settings window.
 */
function NotchControls({ voice, t, children }: { voice: VoiceControls & Voice; t: Messages; children?: ReactNode }) {
  return (
    <div className="notch-controls">
      <button
        type="button"
        className="notch-control"
        aria-pressed={voice.muted}
        aria-label={voice.muted ? t.unmute : t.mute}
        title={voice.muted ? t.unmute : t.mute}
        data-muted={voice.muted ? '' : undefined}
        onClick={(event) => {
          // A click here only mutes or unmutes: it does not go on to the closed notch, which would open it.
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

/**
 * One thing said or shown in the conversation. In the answer Jarvis is reading aloud, `spoken` marks the sentence
 * it reads now. `readTo`, for an answer being read aloud, is how much of it shows before that sentence: the rest
 * waits for the voice, and the sentence itself comes word by word as it is said (`pace`), `onGrow` each time.
 */
export function ExchangeItem({
  item,
  t,
  spoken,
  readTo,
  pace = null,
  onGrow,
}: {
  item: Item;
  t: Messages;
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
    case 'notice':
      return (
        <div className="said-notice">
          <NoticeCard kind={item.notice} message={item.message} url={item.url} />
        </div>
      );
    case 'assistant': {
      const text = answerText(item);
      // Its links show as links (LinkedText); the places below are in the text as written.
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
      if (!text && !item.failed) return null;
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
          {item.failed ? <p className="said-note">{t.failed}</p> : null}
        </div>
      );
    }
  }
}

/**
 * The sentence Jarvis reads aloud now, shown as far as the voice has said it and growing as it goes, like captions
 * written as they are spoken.
 */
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
  // Counted in the characters shown: a link by its words.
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
