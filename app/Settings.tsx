// The settings window: a fixed page that Jarvis brings to the front when asked in the talk (settings_open), or
// the first-run steps do. It is made hidden when the app starts and only hidden when closed; each section reads what it
// shows afresh whenever the window is shown. Each setting lives in its own tab, so more (the model, what
// Jarvis may do on the Mac, the words speech recognition should hear) are added as entries of SECTIONS without
// touching the rest.
import { Tabs, TabsList, TabsPanel, TabsTab, TabsTabIcon } from '@ui-sdk/react/tabs';
import { AudioLines, BookOpen, Bot, Ear, type LucideIcon, Plug, SlidersHorizontal } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';

import { type Messages, useMessages } from './i18n/index.ts';
import { takeAskedSection } from './settings-open.ts';
import { AgentSection } from './SettingsAgent.tsx';
import { AlwaysSection } from './SettingsAlways.tsx';
import { ExtensionsSection } from './SettingsExtensions.tsx';
import { GeneralSection } from './SettingsGeneral.tsx';
import { HearingSection, SpeakingSection } from './SettingsVoice.tsx';
import { connect, type Connection, SettingsClient } from './wrapper.ts';

interface Section {
  id: string;
  title: keyof Messages;
  icon: LucideIcon;
  /** `shown` changes each time the window is shown, so the section reads its settings again. */
  render(line: { connection: Connection; client: SettingsClient }, shown: number): ReactNode;
}

const SECTIONS: Section[] = [
  {
    id: 'general',
    icon: SlidersHorizontal,
    title: 'generalTitle',
    render: ({ connection }) => <GeneralSection connection={connection} />,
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
    id: 'extensions',
    icon: Plug,
    title: 'extensionsTitle',
    render: ({ client }, shown) => <ExtensionsSection client={client} shown={shown} />,
  },
  {
    id: 'always',
    icon: BookOpen,
    title: 'alwaysTitle',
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

  return (
    <main className="settings">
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
            {line ? each.render(line, shown) : <p className="settings-empty">{t.settingsConnecting}</p>}
          </TabsPanel>
        ))}
      </Tabs>
    </main>
  );
}
