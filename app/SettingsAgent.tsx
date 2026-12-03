// The settings window's Agent section: how Jarvis's Claude Code signs in (the owner's own login, or an Anthropic
// API key kept in the macOS Keychain), the model it thinks with (ModelField.tsx), how it asks before a step
// (AgentPermissions.tsx), the memory it keeps (MemoryPicker.tsx) and where its SOUL.md is. The same choices as the
// first-run steps' (Onboarding.tsx), kept by the wrapper (wrapper/setup.ts) and used from the next message on.
import { Bot, Brain, ScrollText, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { AgentAuth } from './AgentAuth.tsx';
import { AgentPermissions } from './AgentPermissions.tsx';
import { useMessages } from './i18n/index.ts';
import { MemoryPicker } from './MemoryPicker.tsx';
import { ModelField } from './ModelField.tsx';
import { type Connection, readAlways, SetupClient, type SetupView } from './wrapper.ts';

export function AgentSection({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [setup, setSetup] = useState<SetupView | null>(null);
  const [failed, setFailed] = useState(false);
  const [soul, setSoul] = useState<string | null>(null);
  // Counts the changes made here, so a read that started before one never puts the older setup back.
  const changes = useRef(0);
  const changed = useCallback((next: SetupView) => {
    changes.current += 1;
    setSetup(next);
  }, []);

  // Read again each time the window is shown.
  useEffect(() => {
    const before = changes.current;
    new SetupClient(connection).read().then(
      (found) => {
        if (changes.current !== before) return;
        setSetup(found);
        setFailed(found === null);
      },
      () => {
        if (changes.current === before) setFailed(true);
      },
    );
    readAlways(connection).then(
      (always) => setSoul(always.soul),
      () => setSoul(null),
    );
  }, [connection, shown]);

  if (failed) return <p className="settings-empty">{t.setupUnreadable}</p>;
  if (!setup) return <p className="settings-empty">{t.settingsConnecting}</p>;
  if (setup.harness !== 'claude-code') {
    return <p className="settings-empty">{t.onboardingAgentOther(setup.harness)}</p>;
  }

  return (
    <>
      <div className="settings-group">
        <h3 className="with-icon">
          <Bot size={15} aria-hidden />
          Claude Code
        </h3>
        <AgentAuth connection={connection} setup={setup} onSetup={changed} />
        <ModelField connection={connection} t={t} label={t.model} shown={shown} />
      </div>
      <div className="settings-group">
        <h3 className="with-icon">
          <ShieldCheck size={15} aria-hidden />
          {t.permissionTitle}
        </h3>
        <AgentPermissions connection={connection} setup={setup} onSetup={changed} t={t} />
      </div>
      <div className="settings-group">
        <h3 className="with-icon">
          <Brain size={15} aria-hidden />
          {t.memoryTitle}
        </h3>
        <MemoryPicker connection={connection} setup={setup} onSetup={changed} t={t} />
      </div>
      {soul ? (
        <div className="settings-group">
          <h3 className="with-icon">
            <ScrollText size={15} aria-hidden />
            {t.soulTitle}
          </h3>
          <div className="grouped">
            <div className="grouped-row grouped-stack">
              <span>{t.soulAbout}</span>
              <code className="settings-where">{soul}</code>
            </div>
          </div>
        </div>
      ) : null}
      <p className="settings-sub">{t.agentFromNextMessage}</p>
    </>
  );
}
