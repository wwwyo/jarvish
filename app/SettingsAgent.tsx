// The settings window's Agent section: how Jarvis's Claude Code signs in (the owner's own login, or an Anthropic
// API key kept in the macOS Keychain), Code Mode, and whether it may use the work folder. The same choices as the
// first-run steps' (Onboarding.tsx), kept by the wrapper (wrapper/setup.ts) and used from the next message on.
import { useEffect, useState } from 'react';
import { AgentAuth } from './AgentAuth.tsx';
import { useMessages } from './i18n/index.ts';
import { CodeModeSwitch, FolderTrust } from './Onboarding.tsx';
import { type Connection, SetupClient, type SetupView } from './wrapper.ts';

export function AgentSection({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [setup, setSetup] = useState<SetupView | null>(null);
  const [failed, setFailed] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: read again each time the window is shown
  useEffect(() => {
    new SetupClient(connection).read().then(
      (found) => {
        setSetup(found);
        setFailed(found === null);
      },
      () => setFailed(true),
    );
  }, [connection, shown]);

  if (failed) return <p className="settings-empty">{t.setupUnreadable}</p>;
  if (!setup) return <p className="settings-empty">{t.settingsConnecting}</p>;
  if (setup.harness !== 'claude-code') return <p className="settings-empty">{t.onboardingAgentOther(setup.harness)}</p>;

  return (
    <>
      <div className="settings-group">
        <h3>Claude Code</h3>
        <AgentAuth connection={connection} setup={setup} onSetup={setSetup} />
      </div>
      <div className="settings-group">
        <CodeModeSwitch connection={connection} setup={setup} onSetup={setSetup} t={t} />
      </div>
      <div className="settings-group">
        <h3>{t.onboardingFolderTitle}</h3>
        <FolderTrust connection={connection} setup={setup} onSetup={setSetup} t={t} />
      </div>
      <p className="settings-sub">{t.agentFromNextMessage}</p>
    </>
  );
}
