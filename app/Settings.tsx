// The settings window: a fixed page that the panel's gear button, or Jarvis in the talk (settings_open), brings
// to the front. It is made hidden when the app starts and only hidden when closed; each section reads what it
// shows afresh whenever the window is shown. Each setting lives in its own section, so more (the model, the
// voice, what Jarvis may do on the Mac, the words speech recognition should hear) are added as entries of
// SECTIONS without touching the rest.
import { type ReactNode, useEffect, useState } from 'react';
import { ExtensionsSection } from './SettingsExtensions.tsx';
import { connect, SettingsClient } from './wrapper.ts';

interface Section {
  id: string;
  title: string;
  /** One line on what the section holds. */
  about: string;
  /** `shown` changes each time the window is shown, so the section reads its settings again. */
  render(client: SettingsClient, shown: number): ReactNode;
}

const SECTIONS: Section[] = [
  {
    id: 'extensions',
    title: 'MCP・プラグイン・スキル',
    about: 'Jarvis に足した MCP サーバー・プラグイン・スキルと、道具ごとの確認です。',
    render: (client, shown) => <ExtensionsSection client={client} shown={shown} />,
  },
];

export function Settings() {
  const [client, setClient] = useState<SettingsClient | null>(null);
  const [shown, setShown] = useState(0);
  const [open, setOpen] = useState(SECTIONS[0]?.id ?? '');

  // The app starts the wrapper; its token file appears once it is up.
  useEffect(() => {
    let stopped = false;
    (async () => {
      while (!stopped) {
        const connection = await connect();
        if (stopped) return;
        if (connection) return setClient(new SettingsClient(connection));
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    })();
    return () => {
      stopped = true;
    };
  }, []);

  useEffect(() => {
    const again = () => {
      if (document.visibilityState === 'visible') setShown((count) => count + 1);
    };
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, []);

  const section = SECTIONS.find((each) => each.id === open) ?? SECTIONS[0];

  return (
    <main className="settings">
      <header className="settings-head">
        <h1>Jarvis の設定</h1>
      </header>
      {SECTIONS.length > 1 ? (
        <nav className="settings-nav" aria-label="設定の項目">
          {SECTIONS.map((each) => (
            <button
              key={each.id}
              type="button"
              aria-current={each.id === section?.id ? 'page' : undefined}
              onClick={() => setOpen(each.id)}
            >
              {each.title}
            </button>
          ))}
        </nav>
      ) : null}
      {section ? (
        <section className="settings-section" aria-labelledby={`section-${section.id}`}>
          <h2 id={`section-${section.id}`}>{section.title}</h2>
          <p className="settings-sub">{section.about}</p>
          {client ? section.render(client, shown) : <p className="settings-empty">Jarvis につないでいます…</p>}
        </section>
      ) : null}
    </main>
  );
}
