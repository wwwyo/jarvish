import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
// The settings window's general section: the assistant's name and how the owner calls it, the language, and
// whether Jarvis opens at login. The owner picks the
// language here; until they do it is the Mac's (English when the Mac's is none Jarvis has), and it is never
// guessed from what they say. The wrapper keeps it, so Jarvis answers in it and the voice reads it, and every
// window's words follow it at once.
import { Languages, MessageSquarePlus, Power } from 'lucide-react';
import { useEffect, useState } from 'react';

import { IDLE_MINUTES, type IdleMinutes } from '../src/idle.ts';
import { SelectField } from './form-parts.tsx';
import { followWrapper, type Language, LANGUAGES, pickLanguage, useLanguage, useMessages } from './i18n/index.ts';
import { AssistantFields } from './SettingsAssistant.tsx';
import { type Connection, setStartAtLogin, SetupClient, startAtLogin } from './wrapper.ts';

export function GeneralSection({ connection, shown }: { connection: Connection; shown?: number }) {
  const t = useMessages();
  const language = useLanguage();
  const [failed, setFailed] = useState(false);
  const [login, setLogin] = useState<boolean | null>(null);
  const [loginFailed, setLoginFailed] = useState(false);
  const [idle, setIdle] = useState<IdleMinutes | null>(null);
  const [idleFailed, setIdleFailed] = useState<string | null>(null);

  useEffect(() => {
    void followWrapper(connection);
    startAtLogin().then(setLogin, () => setLogin(null));
    new SetupClient(connection).read().then(
      (setup) => setIdle(setup?.idleMinutes ?? null),
      () => setIdle(null),
    );
  }, [connection, shown]);

  return (
    <>
      <AssistantFields connection={connection} shown={shown} />
      <SelectField
        label={
          <>
            <Languages size={14} aria-hidden />
            {t.language}
          </>
        }
        value={language}
        choices={(Object.entries(LANGUAGES) as [Language, string][]).map(([code, name]) => ({
          value: code,
          label: name,
        }))}
        onPick={async (picked) => setFailed(!(await pickLanguage(connection, picked as Language)))}
        description={failed ? <span className="settings-note-failed">{t.languageNotKept}</span> : undefined}
      />
      {idle === null ? null : (
        <SelectField
          label={
            <>
              <MessageSquarePlus size={14} aria-hidden />
              {t.idleTitle}
            </>
          }
          value={String(idle)}
          choices={IDLE_MINUTES.map((minutes) => ({ value: String(minutes), label: t.idleChoice(minutes) }))}
          onPick={async (picked) => {
            const answer = await new SetupClient(connection)
              .change({ idleMinutes: Number(picked) as IdleMinutes })
              .catch(() => ({ status: 0 }));
            if ('idleMinutes' in answer) {
              setIdle(answer.idleMinutes);
              setIdleFailed(null);
            } else setIdleFailed('error' in answer ? answer.error : t.changeFailed(answer.status));
          }}
          description={idleFailed ? <span className="settings-note-failed">{idleFailed}</span> : undefined}
        />
      )}
      <Field className="form-field form-toggle">
        <Switch
          checked={login === true}
          disabled={login === null}
          onCheckedChange={async (on) => {
            const now = await setStartAtLogin(on).catch(() => null);
            setLoginFailed(now === null);
            if (now !== null) setLogin(now);
          }}
        >
          <SwitchThumb />
        </Switch>
        <FieldLabel>
          <Power size={14} aria-hidden />
          {t.loginTitle}
        </FieldLabel>
        {loginFailed ? (
          <FieldDescription className="settings-note-failed">{t.accessLoginFailed}</FieldDescription>
        ) : null}
      </Field>
    </>
  );
}
