import { Globe, PanelsTopLeft, SquareTerminal } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useMessages } from './i18n/index.ts';
import { ChipCell, RemovableChip } from './PhraseTable.tsx';
import { type Connection, type OutsideCommand, SetupClient, type SetupView } from './wrapper.ts';

type Sent = Promise<SetupView | { error: string } | { status: number }>;

export function AllowedSection({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [setup, setSetup] = useState<SetupView | null>(null);
  const [failed, setFailed] = useState(false);
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const changes = useRef(0);
  const client = new SetupClient(connection);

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

  const change = useCallback(
    async (send: () => Sent) => {
      setNote(null);
      setChanging(true);
      try {
        const answer = await send().catch(() => ({ status: 0 }));
        if ('auth' in answer) {
          changes.current += 1;
          setSetup(answer);
          return true;
        }
        setNote('error' in answer && answer.error === 'not-a-host' ? t.networkNotAHost : t.setupNotKept);
        return false;
      } finally {
        setChanging(false);
      }
    },
    [t],
  );

  if (failed) return <p className="settings-empty">{t.setupUnreadable}</p>;
  if (!setup) return <p className="settings-empty">{t.settingsConnecting}</p>;
  const claudeCode = setup.harness === 'claude-code';

  return (
    <>
      <p className="settings-sub">{t.allowedLead}</p>
      {claudeCode ? (
        <div className="settings-group">
          <h3 className="with-icon">
            <Globe size={15} aria-hidden />
            {t.networkTitle}
          </h3>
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
        </div>
      ) : null}
      {claudeCode ? (
        <div className="settings-group">
          <h3 className="with-icon">
            <SquareTerminal size={15} aria-hidden />
            {t.outsideTitle}
          </h3>
          <p className="settings-sub">{t.outsideLead}</p>
          <div className="chip-cell">
            {setup.outsideCommands.map((rule) => (
              <RemovableChip
                key={JSON.stringify(rule)}
                text={commandText(rule)}
                removeLabel={t.allowedRemove(commandText(rule))}
                disabled={changing}
                onRemove={() => void change(() => client.removeOutsideCommand(rule))}
              />
            ))}
          </div>
          {setup.outsideCommands.length === 0 ? <p className="settings-sub">{t.allowedNone}</p> : null}
        </div>
      ) : null}
      <div className="settings-group">
        <h3 className="with-icon">
          <PanelsTopLeft size={15} aria-hidden />
          {t.visualReadsTitle}
        </h3>
        <p className="settings-sub">{t.visualReadsLead}</p>
        <div className="chip-cell">
          {setup.visualReads.map((read) => (
            <RemovableChip
              key={JSON.stringify(read)}
              text={t.visualRead(read.title, read.host)}
              removeLabel={t.allowedRemove(t.visualRead(read.title, read.host))}
              disabled={changing}
              onRemove={() => void change(() => client.removeVisualRead(read))}
            />
          ))}
        </div>
        {setup.visualReads.length === 0 ? <p className="settings-sub">{t.allowedNone}</p> : null}
      </div>
      {note ? (
        <p className="settings-note settings-note-failed" role="status">
          {note}
        </p>
      ) : null}
    </>
  );
}

function commandText(rule: OutsideCommand): string {
  return rule.more ? `${rule.command} …` : rule.command;
}
