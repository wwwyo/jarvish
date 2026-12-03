// The Jarvis panel, shaped like a notch at the top centre of the screen, under the menu bar. The voice is always
// on, with no button to press (use-voice.ts), so the notch is all that shows while nothing is going on: a signal
// that moves with the voices and a line that says what Jarvis is doing. When Jarvis has something for the owner
// (their words were taken, it answers, it asks, a notice) the notch grows down into a dark card with the last
// exchange, the question, a one-line box to type in when talking is not the moment, and the model at its foot;
// it closes by itself once the answer has had time to be read (notch.ts). A click on the notch opens or closes
// it. UI pieces and visuals show in windows of their own, one per subject (Canvas.tsx), not here: the panel, which
// is always there, opens them as Jarvis shows things (use-views.ts).
// Everything Claude Code's hooks raise (a permission, its own question, a block, an error, a sign-in) is
// drawn here from ready-made parts at once; no AI is called to draw them.
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { AlertCircle, PanelsTopLeft, RotateCw, Square } from 'lucide-react';
import { type CSSProperties, type FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { AskCard } from './AskCard.tsx';
import { answerWindows, type Item, lastExchange, orbState } from './conversation.ts';
import { type Messages, useLanguage, useMessages } from './i18n/index.ts';
import { closesAt, glassPane, notchOpen } from './notch.ts';
import { NotchSignal } from './Notch.tsx';
import { NoticeCard } from './NoticeCard.tsx';
import { Onboarding } from './Onboarding.tsx';
import { SignIn } from './SignIn.tsx';
import { ActivityLine, StatusMeta } from './StatusBar.tsx';
import { useConversation } from './use-conversation.ts';
import { useViews } from './use-views.ts';
import { useVoice, type Voice } from './use-voice.ts';
import { Listening, VoiceNoteLine } from './VoiceMarks.tsx';
import {
  type Models,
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
  const [input, setInput] = useState('');
  // A send whose answer never came back. Sent again with the same key, so it never makes a second turn.
  const [unsent, setUnsent] = useState<{ text: string; key: string } | null>(null);
  const [retry, setRetry] = useState<string | null>(null);
  const [models, setModels] = useState<Models | null>(null);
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
  // An example the owner pressed "try" on in the last step, sent once the conversation is reached.
  const [tryText, setTryText] = useState<string | null>(null);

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

  // The models the menu offers. A failed read is tried again a little later, so the menu comes back by itself.
  useEffect(() => {
    if (!client) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = (wait: number) => {
      client.models().then(
        (found) => !stopped && setModels(found),
        (error: unknown) => {
          console.warn('[jarvis] models:', error);
          if (!stopped) timer = setTimeout(() => load(Math.min(wait * 2, 60_000)), wait);
        },
      );
    };
    load(2_000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [client]);

  // Whether a pick has answered yet (the wrapper's `pending`) settles when the harness restarts with it and says
  // which model answers, which is later than the pick: the model answering changes, or, when the pick happens to
  // be the model that already answered, the turn it went out with ends. Read the list again at either, so the
  // menu stops saying 次の発言から without a reload.
  const answering = state.model?.id ?? null;
  const betweenTurns = state.turnId === null;
  useEffect(() => {
    // Nothing has been said yet, so nothing picked can have answered.
    if (!client || (answering === null && betweenTurns)) return;
    client.models().then(setModels, (error: unknown) => console.warn('[jarvis] models:', error));
  }, [client, answering, betweenTurns]);

  const exchange = lastExchange(state);
  const last = exchange.at(-1);
  const lastText = last?.kind === 'assistant' ? last.parts.filter((part) => part.type === 'text').length : 0;

  // Follows the answer as it streams in by scrolling the exchange alone. scrollIntoView would also scroll the
  // panel's page while the window is still smaller than the card that just grew, which cut off the card's top
  // left until the next scroll.
  useEffect(() => {
    const box = exchangeBox.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [exchange.length, lastText, last]);

  const deliver = async (pending: { text: string; key: string }) => {
    if (!client) return;
    setUnsent(pending);
    try {
      const result = await client.send(pending.text, pending.key);
      setUnsent(null);
      setRetry('retry' in result ? result.message : null);
    } catch {
      // It may or may not have arrived: keep the words and the key to send again.
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const message = input.trim();
    // With no button to grey out, Enter works before Jarvis is connected: keep the words until it is.
    if (!message || !client) return;
    setInput('');
    await deliver({ text: message, key: crypto.randomUUID() });
  };

  const pickModel = async (model: string | null) => {
    if (!client) return;
    try {
      await client.setModel(model);
      setModels(await client.models());
    } catch (error) {
      console.warn('[jarvis] model:', error);
    }
  };

  useEffect(() => {
    if (!tryText || !client) return;
    setTryText(null);
    void deliver({ text: tryText, key: crypto.randomUUID() });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Sent once, when both are there.
  }, [tryText, client]);

  const busy = state.turnId !== null;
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
  const [typing, setTyping] = useState(false);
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
  // The owner's words while they talk, until their turn is sent; not in quiet mode, where talk is not for Jarvis.
  const hearing = voice.quiet ? null : voice.hearing;
  // A new turn being heard is news, as a new answer is.
  // oxlint-disable react-hooks/exhaustive-deps
  useEffect(() => {
    if (hearing !== null) setDismissed(false);
  }, [hearing === null]);
  // oxlint-enable react-hooks/exhaustive-deps
  // Each phrase the owner says starts the wait again, and so does Jarvis's voice when it stops.
  useEffect(() => {
    if (hearing !== null) setLastTalk(Date.now());
  }, [hearing]);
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
    hearing: hearing !== null,
    speaking: voice.speaking,
    lastTalk,
    dismissed,
    pinned,
    engaged: typing || (resting && shownOpen.current),
    now: Math.max(now, Date.now()),
  });
  shownOpen.current = open;

  const toggleOpen = () => {
    if (open) {
      setPinned(false);
      setDismissed(true);
      setResting(false);
    } else {
      setPinned(true);
    }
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
        onDone={async (text) => {
          // What the owner chose may have changed the way in: read it again before asking about a sign-in.
          const now = await new SetupClient(connection).read().catch(() => null);
          setSetupRead({ auth: now?.auth ?? 'subscription' });
          setOnboarding(null);
          setTryText(text);
        }}
      />
    );
  }

  if (signIn) {
    return <SignIn client={signIn.client} state={signIn.state} onState={onSignInState} />;
  }

  const idleLine = voiceLine(t, voice);

  const activity = {
    connected: client !== null,
    busy,
    waiting: ask !== undefined,
    startedAt: state.turnStartedAt,
    tools: state.tools,
    lastStep: state.lastStep,
    steps: state.steps,
  };
  // Under a camera notch the top row leaves the notch's width empty: the signal on its left, the state on its
  // right, and what Jarvis is doing on the card's first line. Without one, the row says it itself. The settings
  // window is opened by asking Jarvis for it, so the notch has no button for it.
  const cutout = top.notch > 0;

  return (
    <div
      ref={notch}
      className="notch-frame"
      data-glass={top.glass ? '' : undefined}
      style={{ '--bar': `${top.bar}px`, '--cutout': `${top.notch}px` } as CSSProperties}
    >
      <main
        className="notch"
        data-open={open ? '' : undefined}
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
            onClick={toggleOpen}
          >
            <NotchSignal state={orb} level={voice.level} />
            {cutout ? (
              <>
                <span className="notch-cutout" aria-hidden />
                <span className="notch-glyph" aria-hidden />
              </>
            ) : (
              <ActivityLine activity={activity} idle={idleLine} />
            )}
          </button>
        </div>
        {open ? (
          <div className="notch-card">
            {cutout ? <ActivityLine activity={activity} idle={idleLine} /> : null}
            {ask && client ? (
              <AskCard key={ask.askId} ask={ask} onAnswer={(choice) => client.answer(ask.askId, choice)} />
            ) : null}
            <section ref={exchangeBox} className="exchange" aria-live="polite" aria-label={t.exchangeLabel}>
              {hearing !== null ? (
                // A new turn: its words so far, until it is sent and shows as the owner's words.
                <p className="said said-owner said-hearing">{hearing}</p>
              ) : exchange.length === 0 ? (
                <Listening label={t.exchangeEmpty} />
              ) : (
                exchange.map((item) => <ExchangeItem key={item.id} item={item} t={t} />)
              )}
            </section>
            {unsent && !busy ? (
              <div className="error unsent">
                <AlertCircle size={14} aria-hidden />
                <span>{t.unsentNote}</span>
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
            ) : retry && ask ? (
              <p className="error">{retry}</p>
            ) : null}
            {voice.note ? <VoiceNoteLine note={voice.note} /> : null}
            <form
              className="composer"
              onSubmit={submit}
              onFocus={() => setTyping(true)}
              onBlur={() => setTyping(false)}
              onKeyDown={(event) => {
                // The Enter that ends a Japanese input conversion picks the words; it must not send them.
                if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229))
                  event.preventDefault();
              }}
            >
              {/* One line, and no send button: talking is the way in, and Enter sends what is typed here. */}
              <Input
                aria-label={t.messageLabel}
                placeholder={ask ? t.answerPlaceholder : t.talkPlaceholder}
                value={input}
                onValueChange={setInput}
                autoComplete="off"
                enterKeyHint="send"
              />
              {busy && !ask ? (
                <Button
                  type="button"
                  className="icon-button"
                  aria-label={t.stop}
                  title={t.stop}
                  onClick={() => client?.abort()}
                >
                  <Square size={12} fill="currentColor" aria-hidden />
                </Button>
              ) : null}
            </form>
            <footer className="notch-foot">
              <StatusMeta model={state.model} context={state.context} models={models} onPick={pickModel} />
            </footer>
          </div>
        ) : null}
      </main>
      <span className="notch-ear" data-side="left" aria-hidden />
      <span className="notch-ear" data-side="right" aria-hidden />
    </div>
  );
}

/**
 * The notch's line while nothing else is going on: nothing while the voice listens as it always does, and a few
 * words only when it does not (quiet, no microphone, still starting).
 */
function voiceLine(t: Messages, voice: Voice): string {
  if (voice.state === 'on') return voice.quiet ? t.notchQuiet : '';
  if (voice.state === 'denied') return t.notchMicDenied;
  if (voice.state === 'unsupported') return t.notchVoiceUnsupported;
  if (voice.state === 'away') return t.notchVoiceAway;
  if (voice.state === 'preparing') return t.notchVoicePreparing(voice.progress);
  return t.notchVoiceJoining;
}

function ExchangeItem({ item, t }: { item: Item; t: Messages }) {
  switch (item.kind) {
    case 'user':
      return <p className="said said-owner">{item.text}</p>;
    case 'notice':
      return <NoticeCard kind={item.notice} message={item.message} url={item.url} />;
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
