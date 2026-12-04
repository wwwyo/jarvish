// The Jarvis panel, shaped like a notch at the top centre of the screen, under the menu bar. The voice is always
// on, with no button to press (use-voice.ts), so the notch is all that shows while nothing is going on: a signal
// that moves with the voices and a line that says what Jarvis is doing. When Jarvis has something for the owner
// (they talk, it answers, it asks, a notice) the notch grows down into a dark card of a fixed width with the
// conversation: the last exchange, and above it the exchanges before, rising and fading out as new words come in.
// The owner's words sit on a round fill, their newest at the foot as they are heard, so who said what shows at a
// glance. It closes by itself once the answer has had time to be read (notch.ts). A click anywhere on the closed
// notch opens it; a click on its top row closes it. The top row keeps the microphone's mute in reach, and how full
// the context is at its right end while the card is open; the speaking speed is picked in the settings window.
// There is no box to type in: talking is the way in. UI pieces and visuals show in windows of their own, one per
// subject (Canvas.tsx), and what Jarvis asks the owner (a permission, its own question) in a window of its own at
// the screen's top right (AskWindow.tsx), not here: the panel, which is always there, opens the subjects' windows
// as Jarvis shows things (use-views.ts).
// Everything Claude Code's hooks raise (a permission, its own question, a block, an error, a sign-in) is
// drawn from ready-made parts at once; no AI is called to draw them.
import { listen } from '@tauri-apps/api/event';
import { Button } from '@ui-sdk/react/button';
import { AlertCircle, Mic, MicOff, PanelsTopLeft, RotateCw } from 'lucide-react';
import {
  type CSSProperties,
  type ReactNode,
  type UIEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { answerWindows, type Item, orbState, recentExchanges } from './conversation.ts';
import { type Messages, useLanguage, useMessages } from './i18n/index.ts';
import { closesAt, glassPane, notchOpen, signalOf, type SignalState } from './notch.ts';
import { NotchSignal } from './Notch.tsx';
import { NoticeCard } from './NoticeCard.tsx';
import { Onboarding } from './Onboarding.tsx';
import { SignIn } from './SignIn.tsx';
import { ContextMeter } from './StatusBar.tsx';
import { useConversation } from './use-conversation.ts';
import { useViews } from './use-views.ts';
import { useVoice, type Voice, type VoiceControls } from './use-voice.ts';
import { Listening } from './VoiceMarks.tsx';
import {
  openContext,
  openView,
  placePanel,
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
  // Jarvis asked for the settings window in the talk (settings_open). Only the panel opens it, once. The
  // subjects' windows are opened and closed here too (use-views.ts).
  const { client, connection, state } = useConversation({
    onEvent: (event) => {
      views.onEvent(event);
      voiceEvent.current?.(event);
    },
    onLive: (event, it) => {
      if (event.type === 'open-settings') void showSettings().catch(() => undefined);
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

  const exchange = recentExchanges(state).items;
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
  // Answered in its own window (AskWindow.tsx) or by voice; the panel only stays open while it waits.
  const ask = state.asks.at(-1);
  const orb = orbState(state, client !== null);
  const sheet = onboarding !== null || signIn !== null;
  // The voice joins once the conversation shows, not during the first-run steps, where macOS is first asked for
  // the microphone.
  const voice = useVoice({ enabled: setupRead !== null && !sheet, client, connection, language, words: t });
  voiceEvent.current = voice.onEvent;

  // When the card opens: what Jarvis has for the owner, and what the owner did with it (notch.ts).
  const [lastTalk, setLastTalk] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [resting, setResting] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const lastId = last?.id ?? null;
  // What was already there when the panel opened is not news: only what comes after opens the card.
  const firstSeen = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (firstSeen.current === undefined) {
      firstSeen.current = lastId;
      return;
    }
    if (lastId === firstSeen.current && !busy) return;
    firstSeen.current = null;
    setDismissed(false);
    // A turn ending, or something new coming in, counts as talk: the wait to close starts from here.
    if (!busy) setLastTalk(Date.now());
  }, [busy, lastId, ask?.askId]);
  const shownOpen = useRef(false);
  // The owner's words while they talk, until their turn is sent.
  const hearing = voice.hearing;
  // The owner talking, from the moment the listener hears them start: the card opens then, not once their words
  // are taken down or Jarvis starts to think.
  const talking = voice.talking || hearing !== null;
  // A new turn being heard is news, as a new answer is.
  useEffect(() => {
    if (talking) setDismissed(false);
  }, [talking]);
  // Each phrase the owner says starts the wait again, and so does Jarvis's voice when it stops.
  useEffect(() => {
    if (talking) setLastTalk(Date.now());
  }, [talking, hearing]);
  const spoke = useRef(false);
  useEffect(() => {
    if (spoke.current && !voice.speaking) setLastTalk(Date.now());
    spoke.current = voice.speaking;
  }, [voice.speaking]);
  // Look again when the wait runs out, so the card closes by itself.
  useEffect(() => {
    const closes = closesAt(lastTalk);
    if (closes === null) return;
    const wait = closes - Date.now();
    if (wait <= 0) return;
    const timer = setTimeout(() => setNow(Date.now()), wait + 50);
    return () => clearTimeout(timer);
  }, [lastTalk]);
  const open = notchOpen({
    asking: ask !== undefined,
    busy,
    hearing: talking,
    speaking: voice.speaking,
    lastTalk,
    dismissed,
    pinned,
    engaged: resting && shownOpen.current,
    now: Math.max(now, Date.now()),
  });
  shownOpen.current = open;
  // The card stays a moment after it closes, so it can fold back into the notch instead of vanishing.
  const shown = useLinger(open, CLOSE_MS);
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
  }, [shown, exchange.length, lastText, last, hearing]);
  const onExchangeScroll = (event: UIEvent<HTMLElement>) => {
    const box = event.currentTarget;
    const top = box.scrollTop;
    if (box.scrollHeight - box.clientHeight - top < FOOT_SLACK) atFoot.current = true;
    else if (top < lastTop.current - 1) atFoot.current = false;
    lastTop.current = top;
    markEdges(box);
  };

  const toggleOpen = () => {
    if (open) {
      setPinned(false);
      setDismissed(true);
      setResting(false);
    } else {
      setPinned(true);
    }
  };
  // Turning to another app (a click in it, or bringing it to the front: src-tauri/src/notch.rs) closes the open card
  // as a click on the notch would. A question's own window is apart and stays until it is answered.
  const closeElsewhere = useRef<() => void>(() => undefined);
  closeElsewhere.current = () => {
    if (!open || sheet) return;
    setPinned(false);
    setDismissed(true);
    setResting(false);
  };
  useEffect(() => {
    const stop = listen(ELSEWHERE, () => closeElsewhere.current());
    return () => void stop.then((unlisten) => unlisten()).catch(() => undefined);
  }, []);
  // Closed, the whole notch opens it, its ears and the microphone's place too.
  const openFromAnywhere = open ? undefined : () => setPinned(true);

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
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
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
  });

  // Under a camera notch the top row leaves the notch's width empty: the signal on its left, the microphone and
  // the context on its right. No state is said in words: the signal's motion says it. The settings window is
  // opened by asking Jarvis for it, so the notch has no button for it.
  const cutout = top.notch > 0;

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
        data-state={orb}
        onMouseEnter={() => setResting(true)}
        onMouseLeave={() => setResting(false)}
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
              toggleOpen();
            }}
          >
            <NotchSignal state={signal} level={voice.level} label={signalLabel(t, signal, voice)} />
          </button>
          {cutout ? <span className="notch-cutout" aria-hidden /> : null}
          <NotchControls voice={voice} t={t}>
            {shown && state.context ? (
              <ContextMeter
                context={state.context}
                onOpen={() => void openContext(t.contextTitle).catch(() => undefined)}
              />
            ) : null}
          </NotchControls>
        </div>
        {shown ? (
          <div className="notch-card">
            <section
              ref={exchangeBox}
              className="exchange"
              aria-live="polite"
              aria-label={t.exchangeLabel}
              onScroll={onExchangeScroll}
            >
              {exchange.length === 0 && !hearing ? (
                <Listening label={t.exchangeEmpty} />
              ) : (
                exchange.map((item) => <ExchangeItem key={item.id} item={item} t={t} />)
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
        onClick={() => voice.setMuted(!voice.muted)}
      >
        {voice.muted ? <MicOff size={17} aria-hidden /> : <Mic size={17} aria-hidden />}
      </button>
      {children}
    </div>
  );
}

/** One thing said or shown in the conversation. */
function ExchangeItem({ item, t }: { item: Item; t: Messages }) {
  switch (item.kind) {
    case 'user':
      return <p className="said said-owner">{item.text}</p>;
    case 'notice':
      return (
        <div className="said-notice">
          <NoticeCard kind={item.notice} message={item.message} url={item.url} />
        </div>
      );
    case 'assistant': {
      const text = item.parts
        .flatMap((part) => (part.type === 'text' ? [part.text] : []))
        .join('\n\n')
        .trim();
      const shown = item.parts.filter((part) => part.type !== 'text').length;
      const windows = answerWindows(item.parts);
      return (
        <div className={`said said-jarvis${item.failed ? ' said-failed' : ''}`}>
          {text ? <p>{text}</p> : null}
          {shown > 0 ? (
            <Button
              type="button"
              data-variant="secondary"
              className="shown-elsewhere"
              aria-label={t.shownElsewhere(shown)}
              title={t.shownElsewhere(shown)}
              onClick={() => {
                for (const { window, title } of windows) void openView(window, title).catch(() => undefined);
              }}
            >
              <PanelsTopLeft size={16} aria-hidden />
              {shown > 1 ? <span className="shown-count">{shown}</span> : null}
            </Button>
          ) : null}
          {item.failed ? <p className="said-note">{t.failed}</p> : null}
        </div>
      );
    }
  }
}
