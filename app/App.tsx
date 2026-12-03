// The Jarvis panel, shaped like a voice assistant and kept small: a gear in the top-right corner that opens the
// settings window (Settings.tsx), the assistant at the top, a round shape that shows what Jarvis is doing (and
// gives way to a question Jarvis waits on), under it the last exchange only, then a one-line box to type in, with
// the switch for the voice (whose microphone and speaker are the panel's own) and the send button inside it, and
// at the foot the step it is on, the model it thinks with and how full that model's context is. UI pieces and visuals show in their own window (Canvas.tsx), not here.
// Everything Claude Code's hooks raise (a permission, its own question, a block, an error, a sign-in) is
// drawn here from ready-made parts at once; no AI is called to draw them.
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { ArrowUp, LoaderCircle, Mic, MicOff, PanelsTopLeft, Settings as SettingsIcon, Square } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { AskCard } from './AskCard.tsx';
import { type Item, lastExchange, orbState } from './conversation.ts';
import { type Messages, useMessages } from './i18n/index.ts';
import { NoticeCard } from './NoticeCard.tsx';
import { Onboarding } from './Onboarding.tsx';
import { Orb } from './Orb.tsx';
import { SignIn } from './SignIn.tsx';
import { StatusBar } from './StatusBar.tsx';
import { useConversation } from './use-conversation.ts';
import { startVoice, type VoiceLink } from './voice.ts';
import { ORB_FOLLOWS } from './voice-level.ts';
import {
  type Models,
  SetupClient,
  type SetupView,
  SignInClient,
  type SignInState,
  showCanvas,
  showSettings,
} from './wrapper.ts';

/** How many times the app asks whether Claude Code is signed in before it goes on without knowing. */
const SIGN_IN_CHECKS = 5;

/** What the panel says about the voice, by its key in the words (i18n/). */
type VoiceNote = 'voiceCut' | 'noEchoCancelling' | 'micNotAllowed' | 'voiceNotJoined';

export function App() {
  const t = useMessages();
  // Jarvis asked for the settings window in the talk (settings_open). Only the panel opens it, once.
  const { client, connection, state } = useConversation({
    onLive: (event) => {
      if (event.type === 'open-settings') void showSettings().catch(() => undefined);
    },
  });
  const [input, setInput] = useState('');
  // A send whose answer never came back. Sent again with the same key, so it never makes a second turn.
  const [unsent, setUnsent] = useState<{ text: string; key: string } | null>(null);
  const [retry, setRetry] = useState<string | null>(null);
  const [models, setModels] = useState<Models | null>(null);
  const exchangeEnd = useRef<HTMLDivElement>(null);
  const [voice, setVoice] = useState<VoiceLink | null>(null);
  const [joining, setJoining] = useState(false);
  const [voiceNote, setVoiceNote] = useState<VoiceNote | null>(null);
  const hangingUp = useRef(false);

  // The microphone is let go of when the panel goes.
  useEffect(() => () => voice?.stop(), [voice]);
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the answer as it streams in
  useEffect(() => {
    exchangeEnd.current?.scrollIntoView({ block: 'end' });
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
    setInput('');
    if (message) await deliver({ text: message, key: crypto.randomUUID() });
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

  const toggleVoice = async () => {
    if (voice) {
      hangingUp.current = true;
      voice.stop();
      return;
    }
    setJoining(true);
    setVoiceNote(null);
    hangingUp.current = false;
    try {
      const link = await startVoice(ORB_FOLLOWS, () => {
        setVoice(null);
        if (!hangingUp.current) setVoiceNote('voiceCut');
      });
      setVoice(link);
      if (!link.echoCancelled) setVoiceNote('noEchoCancelling');
    } catch (error) {
      console.warn('[jarvis] voice:', error);
      setVoiceNote(
        error instanceof DOMException && error.name === 'NotAllowedError' ? 'micNotAllowed' : 'voiceNotJoined',
      );
    } finally {
      setJoining(false);
    }
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: sent once, when both are there
  useEffect(() => {
    if (!tryText || !client) return;
    setTryText(null);
    void deliver({ text: tryText, key: crypto.randomUUID() });
  }, [tryText, client]);

  const busy = state.turnId !== null;
  const ask = state.asks.at(-1);
  const orb = orbState(state, client !== null);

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

  return (
    <main className="panel">
      <Button
        type="button"
        className="settings-open"
        data-variant="secondary"
        aria-label={t.openSettings}
        title={t.openSettings}
        onClick={() => void showSettings().catch(() => undefined)}
      >
        <SettingsIcon size={16} aria-hidden />
      </Button>
      <section className="stage" data-asking={ask ? '' : undefined}>
        <Orb state={orb} small={ask !== undefined} level={voice ? voice.level : null} />
        {ask && client ? (
          <AskCard key={ask.askId} ask={ask} onAnswer={(choice) => client.answer(ask.askId, choice)} />
        ) : null}
      </section>
      <section className="exchange" aria-live="polite" aria-label={t.exchangeLabel}>
        {exchange.length === 0 ? (
          <p className="exchange-empty">{t.exchangeEmpty}</p>
        ) : (
          exchange.map((item) => <ExchangeItem key={item.id} item={item} t={t} />)
        )}
        <div ref={exchangeEnd} aria-hidden />
      </section>
      {unsent && !busy ? (
        <div className="error">
          <p>{t.unsentNote}</p>
          <Button type="button" onClick={() => deliver(unsent)}>
            {t.sendAgain}
          </Button>
        </div>
      ) : retry && ask ? (
        <p className="error">{retry}</p>
      ) : null}
      {voiceNote ? (
        <p className="voice-note" role="status">
          {t[voiceNote]}
        </p>
      ) : null}
      <form
        className="composer"
        onSubmit={submit}
        onKeyDown={(event) => {
          // The Enter that ends a Japanese input conversion picks the words; it must not send them.
          if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
        }}
      >
        {/* One line: Enter sends. */}
        <Input
          aria-label={t.messageLabel}
          placeholder={ask ? t.answerPlaceholder : t.talkPlaceholder}
          value={input}
          onValueChange={setInput}
          autoComplete="off"
        />
        <Button
          type="button"
          data-variant="secondary"
          className="icon-button"
          aria-pressed={voice !== null}
          aria-label={joining ? t.voiceJoining : voice ? t.voiceOff : t.voiceOn}
          title={joining ? t.voiceJoining : voice ? t.voiceOff : t.voiceOn}
          disabled={joining}
          onClick={() => void toggleVoice()}
        >
          {joining ? (
            <LoaderCircle size={16} className="spin" aria-hidden />
          ) : voice ? (
            <MicOff size={16} aria-hidden />
          ) : (
            <Mic size={16} aria-hidden />
          )}
        </Button>
        {busy && !ask ? (
          <Button
            type="button"
            className="icon-button"
            aria-label={t.stop}
            title={t.stop}
            onClick={() => client?.abort()}
          >
            <Square size={14} fill="currentColor" aria-hidden />
          </Button>
        ) : (
          <Button
            type="submit"
            className="icon-button"
            aria-label={t.send}
            title={t.send}
            disabled={!input.trim() || !client}
          >
            <ArrowUp size={16} aria-hidden />
          </Button>
        )}
      </form>
      <StatusBar
        activity={{
          connected: client !== null,
          busy,
          waiting: ask !== undefined,
          startedAt: state.turnStartedAt,
          tools: state.tools,
          lastStep: state.lastStep,
          steps: state.steps,
        }}
        model={state.model}
        context={state.context}
        models={models}
        onPick={pickModel}
      />
    </main>
  );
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
      return (
        <div className={`said said-jarvis${item.failed ? ' said-failed' : ''}`}>
          {text ? <p>{text}</p> : null}
          {shown > 0 ? (
            <Button
              type="button"
              data-variant="secondary"
              className="with-icon"
              onClick={() => void showCanvas().catch(() => undefined)}
            >
              <PanelsTopLeft size={14} aria-hidden />
              {t.shownElsewhere(shown)}
            </Button>
          ) : null}
          {item.failed ? <p className="said-note">{t.failed}</p> : null}
        </div>
      );
    }
  }
}
