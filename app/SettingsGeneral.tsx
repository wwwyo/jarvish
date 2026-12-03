import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
// The settings window's general section: the assistant's name and how the owner calls it, the language, and
// whether Jarvis opens at login. The owner picks the
// language here; until they do it is the Mac's (English when the Mac's is none Jarvis has), and it is never
// guessed from what they say. The wrapper keeps it, so Jarvis answers in it and the voice reads it, and every
// window's words follow it at once.
import { Languages, Power } from 'lucide-react';
import { useEffect, useState } from 'react';

import { SelectField } from './form-parts.tsx';
import { followWrapper, type Language, LANGUAGES, pickLanguage, useLanguage, useMessages } from './i18n/index.ts';
import { AssistantFields } from './SettingsAssistant.tsx';
import { type Connection, setStartAtLogin, startAtLogin } from './wrapper.ts';

export function GeneralSection({ connection, shown }: { connection: Connection; shown?: number }) {
  const t = useMessages();
  const language = useLanguage();
  const [failed, setFailed] = useState(false);
  const [login, setLogin] = useState<boolean | null>(null);
  const [loginFailed, setLoginFailed] = useState(false);

  useEffect(() => {
    void followWrapper(connection);
    startAtLogin().then(setLogin, () => setLogin(null));
  }, [connection]);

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
