import { Button } from '@ui-sdk/react/button';
import { Textarea } from '@ui-sdk/react/textarea';
import { Bot, Globe, ScrollText, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { AgentAuth } from './AgentAuth.tsx';
import { AgentNetwork } from './AgentNetwork.tsx';
import { AgentPermissions } from './AgentPermissions.tsx';
import { useMessages } from './i18n/index.ts';
import { ModelField } from './ModelField.tsx';
import { type Connection, readAlways, saveSoul, SetupClient, type SetupView } from './wrapper.ts';

export function AgentSection({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [setup, setSetup] = useState<SetupView | null>(null);
  const [failed, setFailed] = useState(false);
  const [soul, setSoul] = useState<{ path: string; text: string | null } | null>(null);
  const changes = useRef(0);
  const changed = useCallback((next: SetupView) => {
    changes.current += 1;
    setSetup(next);
  }, []);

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
      (always) => setSoul({ path: always.soul, text: always.soulText }),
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
        <AgentAuth connection={connection} setup={setup} onSetup={changed} quiet />
        <ModelField connection={connection} t={t} label={t.model} shown={shown} withEffort />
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
          <Globe size={15} aria-hidden />
          {t.networkTitle}
        </h3>
        <AgentNetwork connection={connection} setup={setup} onSetup={changed} t={t} />
      </div>
      {soul ? (
        <div className="settings-group">
          <h3 className="with-icon">
            <ScrollText size={15} aria-hidden />
            {t.soulTitle}
          </h3>
          {soul.text === null ? (
            <p className="settings-note settings-note-failed">{t.soulUnreadable}</p>
          ) : (
            <SoulEditor
              key={soul.text}
              connection={connection}
              path={soul.path}
              text={soul.text}
              onKept={(text) => setSoul({ path: soul.path, text })}
            />
          )}
        </div>
      ) : null}
    </>
  );
}

function SoulEditor({
  connection,
  path,
  text,
  onKept,
}: {
  connection: Connection;
  path: string;
  text: string;
  onKept: (text: string) => void;
}) {
  const t = useMessages();
  const [draft, setDraft] = useState(text);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const save = async () => {
    setSaving(true);
    setFailure(null);
    const answer = await saveSoul(connection, draft).catch(() => ({ status: 0 }));
    setSaving(false);
    if ('soulText' in answer) onKept(answer.soulText ?? draft);
    else setFailure('error' in answer ? answer.error : t.changeFailed(answer.status));
  };
  return (
    <form
      className="soul-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!saving && draft !== text) void save();
      }}
    >
      <Textarea
        className="soul-text"
        title={path}
        aria-label={t.soulTitle}
        placeholder={t.soulEmpty}
        value={draft}
        onValueChange={setDraft}
        rows={12}
        spellCheck={false}
      />
      {failure ? <p className="settings-note settings-note-failed">{failure}</p> : null}
      <div className="sub-page-foot">
        <Button type="submit" data-variant="solid" disabled={saving || draft === text}>
          {t.save}
        </Button>
      </div>
    </form>
  );
}
