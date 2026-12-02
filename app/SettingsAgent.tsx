// The settings window's Agent section: how Jarvis's Claude Code signs in (the owner's own login, or an Anthropic
// API key kept in the macOS Keychain), Code Mode, whether it may use the work folder, and adding a server to the
// other AI tools. The same choices as the first-run steps' (Onboarding.tsx), kept by the wrapper (wrapper/setup.ts)
// and used from the next message on.
import { useCallback, useEffect, useRef, useState } from 'react';
import { AgentAuth } from './AgentAuth.tsx';
import { useMessages } from './i18n/index.ts';
import { CodeModeSwitch, FolderTrust, ShareServers } from './Onboarding.tsx';
import { type Connection, SetupClient, type SetupView } from './wrapper.ts';

export function AgentSection({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [setup, setSetup] = useState<SetupView | null>(null);
  const [failed, setFailed] = useState(false);
  // Counts the changes made here, so a read that started before one never puts the older setup back.
  const changes = useRef(0);
  const changed = useCallback((next: SetupView) => {
    changes.current += 1;
    setSetup(next);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: read again each time the window is shown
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
  }, [connection, shown]);

  if (failed) return <p className="settings-empty">{t.setupUnreadable}</p>;
  if (!setup) return <p className="settings-empty">{t.settingsConnecting}</p>;
  // Adding a server to the other AI tools does not depend on the harness Jarvis runs.
  const sharing = (
    <div className="settings-group">
      <h3>{t.onboardingOthersTitle}</h3>
      <p className="settings-sub">{t.onboardingOthersBody}</p>
      <ShareServers connection={connection} t={t} refresh={shown} />
    </div>
  );

  if (setup.harness !== 'claude-code') {
    return (
      <>
        <p className="settings-empty">{t.onboardingAgentOther(setup.harness)}</p>
        {sharing}
      </>
    );
  }

  return (
    <>
      <div className="settings-group">
        <h3>Claude Code</h3>
        <AgentAuth connection={connection} setup={setup} onSetup={changed} />
      </div>
      <div className="settings-group">
        <CodeModeSwitch connection={connection} setup={setup} onSetup={changed} t={t} />
      </div>
      <div className="settings-group">
        <h3>{t.onboardingFolderTitle}</h3>
        <FolderTrust connection={connection} setup={setup} onSetup={changed} t={t} />
      </div>
      <p className="settings-sub">{t.agentFromNextMessage}</p>
      {sharing}
    </>
  );
}
