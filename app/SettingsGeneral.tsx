import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { Languages, Power } from 'lucide-react';
import { useEffect, useState } from 'react';

import { SelectField } from './form-parts.tsx';
import { followWrapper, type Language, LANGUAGES, pickLanguage, useLanguage, useMessages } from './i18n/index.ts';
import { APP_SETTINGS, onSettingsChanged, writeAppSetting } from './settings.ts';
import { AssistantFields } from './SettingsAssistant.tsx';
import type { Connection } from './wrapper.ts';

export function GeneralSection({ connection, shown }: { connection: Connection; shown?: number }) {
  const t = useMessages();
  const language = useLanguage();
  const [failed, setFailed] = useState(false);
  const [login, setLogin] = useState<boolean | null>(null);
  const [loginFailed, setLoginFailed] = useState(false);

  useEffect(() => {
    void followWrapper(connection);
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
    </>
  );
}
