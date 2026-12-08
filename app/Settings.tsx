import { Tabs, TabsList, TabsPanel, TabsTab, TabsTabIcon } from '@ui-sdk/react/tabs';
import {
  AudioLines,
  Bot,
  Brain,
  CalendarClock,
  Ear,
  ListChecks,
  type LucideIcon,
  Plug,
  SlidersHorizontal,
  SpellCheck,
  SquareKanban,
  Wrench,
} from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import { type Messages, useMessages } from './i18n/index.ts';
import { takeAskedSection } from './settings-open.ts';
import { AgentSection } from './SettingsAgent.tsx';
import { AllowedSection } from './SettingsAllowed.tsx';
import { BoardSection } from './SettingsBoard.tsx';
import { ConnectorsSection } from './SettingsConnectors.tsx';
import { DebugSection } from './SettingsDebug.tsx';
import { GeneralSection } from './SettingsGeneral.tsx';
import { MemorySection } from './SettingsMemory.tsx';
import { SchedulesSection } from './SettingsSchedules.tsx';
import { VocabularySection } from './SettingsVocabulary.tsx';
import { HearingSection, SpeakingSection } from './SettingsVoice.tsx';
import { connect, type Connection, SettingsClient } from './wrapper.ts';

interface Section {
  id: string;
  title: keyof Messages;
  icon: LucideIcon;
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
    id: 'allowed',
    icon: ListChecks,
    title: 'allowedTitle',
    render: ({ connection }, shown) => <AllowedSection connection={connection} shown={shown} />,
  },
  {
    id: 'memory',
    icon: Brain,
    title: 'memoryTitle',
    render: ({ connection }, shown) => <MemorySection connection={connection} shown={shown} />,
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
    id: 'connectors',
    icon: Plug,
    title: 'connectorsTitle',
    render: ({ connection, client }, shown, tab) => (
      <ConnectorsSection connection={connection} client={client} shown={shown} asked={tab} />
    ),
  },
  {
    id: 'schedules',
    icon: CalendarClock,
    title: 'schedulesTitle',
    render: ({ connection }, shown) => <SchedulesSection connection={connection} shown={shown} />,
  },
  {
    id: 'board',
    icon: SquareKanban,
    title: 'boardTitle',
    render: ({ connection }, shown) => <BoardSection connection={connection} shown={shown} />,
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
  const [asked, setAsked] = useState<{ tab: string; count: number } | null>(null);
  const line = useMemo(
    () => (connection ? { connection, client: new SettingsClient(connection) } : null),
    [connection],
  );

  useEffect(() => {
    document.title = t.settingsTitle;
  }, [t]);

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
