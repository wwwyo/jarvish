import { useState } from 'react';

import type { Messages } from './i18n/index.ts';
import { ChipCell } from './PhraseTable.tsx';
import { type Connection, SetupClient, type SetupView } from './wrapper.ts';

export function AgentNetwork({
  connection,
  setup,
  onSetup,
  t,
}: {
  connection: Connection;
  setup: SetupView;
  onSetup: (setup: SetupView) => void;
  t: Messages;
}) {
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const change = async (send: () => Promise<SetupView | { error: string } | { status: number }>) => {
    setNote(null);
    setChanging(true);
    try {
      const answer = await send().catch(() => ({ status: 0 }));
      if ('auth' in answer) {
        onSetup(answer);
        return true;
      }
      setNote('error' in answer && answer.error === 'not-a-host' ? t.networkNotAHost : t.setupNotKept);
      return false;
    } finally {
      setChanging(false);
    }
  };
  const client = new SetupClient(connection);

  return (
    <>
      <p className="settings-sub">{t.networkLead}</p>
      <ChipCell
        chips={setup.networkHosts.map((host) => ({ text: host }))}
        placeholder={t.networkPlaceholder}
        addLabel={t.networkAdd}
        removeLabel={t.networkRemove}
        disabled={changing}
        onAdd={async (hosts) => {
          for (const host of hosts) if (!(await change(() => client.allowHost(host)))) return false;
          return true;
        }}
        onRemove={(host) => void change(() => client.removeHost(host))}
      />
      {setup.networkHosts.length === 0 ? <p className="settings-sub">{t.networkNone}</p> : null}
      {note ? (
        <p className="settings-note settings-note-failed" role="status">
          {note}
        </p>
      ) : null}
    </>
  );
}
