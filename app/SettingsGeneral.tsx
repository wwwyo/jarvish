import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { Languages, MessageSquarePlus, Power } from 'lucide-react';
import { useEffect, useState } from 'react';

import { IDLE_MINUTES, type IdleMinutes } from '../src/idle.ts';
import { SelectField } from './form-parts.tsx';
import { followWrapper, type Language, LANGUAGES, pickLanguage, useLanguage, useMessages } from './i18n/index.ts';
import { APP_SETTINGS, onSettingsChanged, writeAppSetting } from './settings.ts';
import { AssistantFields } from './SettingsAssistant.tsx';
import { ChromeExtension } from './SettingsChrome.tsx';
import { type Connection, saveSetting, SetupClient } from './wrapper.ts';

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
    new SetupClient(connection).read().then(
      (setup) => setIdle(setup?.idleMinutes ?? null),
      () => setIdle(null),
    );
  }, [connection, shown]);

  useEffect(() => {
    const read = () => void APP_SETTINGS.start_at_login.read(language).then(setLogin, () => setLogin(null));
    read();
    return onSettingsChanged(read);
  }, [language, shown]);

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
            const saved = await saveSetting(connection, 'idle_minutes', Number(picked) as IdleMinutes);
            if (saved && 'value' in saved) {
              setIdle(saved.value);
              setIdleFailed(null);
            } else setIdleFailed(saved?.error ?? t.setupNotKept);
          }}
          description={idleFailed ? <span className="settings-note-failed">{idleFailed}</span> : undefined}
        />
      )}
      <Field className="form-field form-toggle">
        <Switch
          checked={login === true}
          disabled={login === null}
          onCheckedChange={async (on) => {
            const kept = await writeAppSetting('start_at_login', on, language).then(
              () => true,
              () => false,
            );
            setLoginFailed(!kept);
            if (!kept) setLogin(await APP_SETTINGS.start_at_login.read(language).catch(() => null));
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
      <ChromeExtension connection={connection} shown={shown} />
    </>
  );
}
