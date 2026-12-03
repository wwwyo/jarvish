// The settings window: a fixed page that the panel's gear button, or Jarvis in the talk (settings_open), brings
// to the front. It is made hidden when the app starts and only hidden when closed; each section reads what it
// shows afresh whenever the window is shown. Each setting lives in its own section, so more (the model, what
// Jarvis may do on the Mac, the words speech recognition should hear) are added as entries of SECTIONS without
// touching the rest.
import { BookOpen, Bot, type LucideIcon, Plug, SlidersHorizontal, Volume2 } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { type Messages, useMessages } from './i18n/index.ts';
import { AgentSection } from './SettingsAgent.tsx';
import { AlwaysSection } from './SettingsAlways.tsx';
import { ExtensionsSection } from './SettingsExtensions.tsx';
import { GeneralSection } from './SettingsGeneral.tsx';
import { VoiceSection } from './SettingsVoice.tsx';
import { takeAskedSection } from './settings-open.ts';
import { type Connection, connect, SettingsClient } from './wrapper.ts';

interface Section {
  id: string;
  title: keyof Messages;
  icon: LucideIcon;
  /** One line on what the section holds. */
  about: keyof Messages;
  /** `shown` changes each time the window is shown, so the section reads its settings again. */
  render(line: { connection: Connection; client: SettingsClient }, shown: number): ReactNode;
}

const SECTIONS: Section[] = [
  {
    id: 'general',
    icon: SlidersHorizontal,
    title: 'generalTitle',
    about: 'generalAbout',
    render: ({ connection }) => <GeneralSection connection={connection} />,
  },
  {
    id: 'agent',
    icon: Bot,
    title: 'agentTitle',
    about: 'agentAbout',
    render: ({ connection }, shown) => <AgentSection connection={connection} shown={shown} />,
  },
  {
    id: 'voice',
    icon: Volume2,
    title: 'voiceTitle',
    about: 'voiceAbout',
    render: () => <VoiceSection />,
  },
  {
    id: 'extensions',
    icon: Plug,
    title: 'extensionsTitle',
    about: 'extensionsAbout',
    render: ({ client }, shown) => <ExtensionsSection client={client} shown={shown} />,
  },
  {
    id: 'always',
    icon: BookOpen,
    title: 'alwaysTitle',
    about: 'alwaysAbout',
    render: ({ connection }, shown) => <AlwaysSection connection={connection} shown={shown} />,
  },
];

export function Settings() {
  const t = useMessages();
  const [connection, setConnection] = useState<Connection | null>(null);
  const [shown, setShown] = useState(0);
  const [open, setOpen] = useState(SECTIONS[0]?.id ?? '');
  const line = useMemo(
    () => (connection ? { connection, client: new SettingsClient(connection) } : null),
    [connection],
  );

  useEffect(() => {
    document.title = t.settingsTitle;
  }, [t]);

  // The app starts the wrapper; its token file appears once it is up.
  useEffect(() => {
    let stopped = false;
    (async () => {
      while (!stopped) {
        const found = await connect();
        if (stopped) return;
        if (found) return setConnection(found);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    })();
    return () => {
      stopped = true;
    };
  }, []);

  useEffect(() => {
    const again = () => {
      if (document.visibilityState !== 'visible') return;
      setShown((count) => count + 1);
      // Another window may have asked for a section (the first-run steps' voice step).
      const asked = takeAskedSection();
      if (asked && SECTIONS.some((each) => each.id === asked)) setOpen(asked);
    };
    again();
    window.addEventListener('focus', again);
    window.addEventListener('storage', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('focus', again);
      window.removeEventListener('storage', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, []);

  const section = SECTIONS.find((each) => each.id === open) ?? SECTIONS[0];

  return (
    <main className="settings">
      <header className="settings-head">
        <h1>{t.settingsTitle}</h1>
      </header>
      {SECTIONS.length > 1 ? (
        <nav className="settings-nav" aria-label={t.settingsSections}>
          {SECTIONS.map((each) => (
            <button
              key={each.id}
              type="button"
              aria-current={each.id === section?.id ? 'page' : undefined}
              onClick={() => setOpen(each.id)}
            >
              <each.icon size={14} aria-hidden />
              {t[each.title] as string}
            </button>
          ))}
        </nav>
      ) : null}
      {section ? (
        <section className="settings-section" aria-labelledby={`section-${section.id}`}>
          <h2 id={`section-${section.id}`} className="with-icon">
            <section.icon size={16} aria-hidden />
            {t[section.title] as string}
          </h2>
          <p className="settings-sub">{t[section.about] as string}</p>
          {line ? section.render(line, shown) : <p className="settings-empty">{t.settingsConnecting}</p>}
        </section>
      ) : null}
    </main>
  );
}
