// The settings window: a fixed page that Jarvis brings to the front when asked in the talk (settings_open), or
// the first-run steps do. It is made hidden when the app starts and only hidden when closed; each section reads what it
// shows afresh whenever the window is shown, and the page comes in the way the notch's card opens. Each setting lives
// in its own tab, so more are added as entries of SECTIONS without touching the rest. Another window can ask for a
// section, and for a tab inside it, as `section/tab` (the first-run steps ask for `connectors/mcp`).
import { Tabs, TabsList, TabsPanel, TabsTab, TabsTabIcon } from '@ui-sdk/react/tabs';
import {
  AudioLines,
  BookA,
  Bot,
  Ear,
  type LucideIcon,
  Plug,
  SlidersHorizontal,
  SpellCheck,
  Wrench,
} from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import { type Messages, useMessages } from './i18n/index.ts';
import { takeAskedSection } from './settings-open.ts';
import { AgentSection } from './SettingsAgent.tsx';
import { CommandsSection } from './SettingsAssistant.tsx';
import { ConnectorsSection } from './SettingsConnectors.tsx';
import { DebugSection } from './SettingsDebug.tsx';
import { GeneralSection } from './SettingsGeneral.tsx';
import { VocabularySection } from './SettingsVocabulary.tsx';
import { HearingSection, SpeakingSection } from './SettingsVoice.tsx';
import { connect, type Connection, SettingsClient } from './wrapper.ts';

interface Section {
  id: string;
  title: keyof Messages;
  icon: LucideIcon;
  /**
   * `shown` changes each time the window is shown, so the section reads its settings again; `tab` is the tab another
   * window asked for, if any.
   */
  render(line: { connection: Connection; client: SettingsClient }, shown: number, tab: string | null): ReactNode;
}

const SECTIONS: Section[] = [
  {
    id: 'general',
    icon: SlidersHorizontal,
    title: 'generalTitle',
    render: ({ connection }, shown) => <GeneralSection connection={connection} shown={shown} />,
  },
  {
    id: 'agent',
    icon: Bot,
    title: 'agentTitle',
    render: ({ connection }, shown) => <AgentSection connection={connection} shown={shown} />,
  },
  {
    id: 'hearing',
    icon: Ear,
    title: 'hearingTitle',
    render: () => <HearingSection />,
  },
  {
    id: 'voice',
    icon: AudioLines,
    title: 'voiceTitle',
    render: () => <SpeakingSection />,
  },
  {
    id: 'vocabulary',
    icon: SpellCheck,
    title: 'vocabularyTitle',
    render: ({ connection }, shown) => <VocabularySection connection={connection} shown={shown} />,
  },
  {
    id: 'commands',
    icon: BookA,
    title: 'commandsTitle',
    render: ({ connection }, shown) => <CommandsSection connection={connection} shown={shown} />,
  },
  {
    id: 'connectors',
    icon: Plug,
    title: 'connectorsTitle',
    render: ({ connection, client }, shown, tab) => (
      <ConnectorsSection connection={connection} client={client} shown={shown} asked={tab} />
    ),
  },
  {
    id: 'debug',
    icon: Wrench,
    title: 'debugTitle',
    render: ({ connection }, shown) => <DebugSection connection={connection} shown={shown} />,
  },
];

export function Settings() {
  const t = useMessages();
  const [connection, setConnection] = useState<Connection | null>(null);
  const [shown, setShown] = useState(0);
  const page = useRef<HTMLElement>(null);

  // Each time the window is shown the page comes in, as the notch's card opens: drawn down from the top while it
  // clears, with the same curve. Only the drawing moves; nothing is laid out again.
  useEffect(() => {
    const enter = () => {
      if (document.visibilityState !== 'visible') return;
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      page.current?.animate(
        [
          { opacity: 0, transform: 'translateY(-10px) scale(0.985)', filter: 'blur(6px)' },
          { opacity: 1, transform: 'none', filter: 'none' },
        ],
        { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      );
    };
    enter();
    document.addEventListener('visibilitychange', enter);
    return () => document.removeEventListener('visibilitychange', enter);
  }, []);
  const [open, setOpen] = useState(SECTIONS[0]?.id ?? '');
  // The tab another window asked for inside a section, with a count so the same ask twice still moves to it.
  const [asked, setAsked] = useState<{ tab: string; count: number } | null>(null);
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
      const [section, tab] = (takeAskedSection() ?? '').split('/');
      if (section && SECTIONS.some((each) => each.id === section)) {
        setOpen(section);
        setAsked(tab ? (now) => ({ tab, count: (now?.count ?? 0) + 1 }) : null);
      }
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

  return (
    <main className="settings" ref={page}>
      {/* The title bar is the page's own top (Overlay in tauri.conf.json), so the glass reaches the top edge; the
          strip by the window's buttons and the heading move the window. */}
      <header className="settings-head" data-tauri-drag-region>
        <h1>{t.settingsTitle}</h1>
      </header>
      <Tabs
        className="settings-tabs"
        orientation="vertical"
        value={open}
        onValueChange={(next) => {
          if (next) setOpen(next);
        }}
      >
        <TabsList aria-label={t.settingsSections}>
          {SECTIONS.map((each) => (
            <TabsTab key={each.id} value={each.id}>
              <TabsTabIcon>
                <each.icon size={15} />
              </TabsTabIcon>
              {t[each.title] as string}
            </TabsTab>
          ))}
        </TabsList>
        {SECTIONS.map((each) => (
          <TabsPanel key={each.id} value={each.id} className="settings-section">
            <h2>{t[each.title] as string}</h2>
            {line ? (
              each.render(line, shown, asked && each.id === open ? `${asked.tab}#${asked.count}` : null)
            ) : (
              <p className="settings-empty">{t.settingsConnecting}</p>
            )}
          </TabsPanel>
        ))}
      </Tabs>
    </main>
  );
}
