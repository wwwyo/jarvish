// The settings window's general section: the language, and whether Jarvis opens at login. The owner picks the
// language here; until they do it is the Mac's (English when the Mac's is none Jarvis has), and it is never
// guessed from what they say. The wrapper keeps it, so Jarvis answers in it and the voice reads it, and every
// window's words follow it at once.
import { Languages, Power } from 'lucide-react';
import { useEffect, useId, useState } from 'react';

import { followWrapper, type Language, LANGUAGES, pickLanguage, useLanguage, useMessages } from './i18n/index.ts';
import { type Connection, setStartAtLogin, startAtLogin } from './wrapper.ts';

export function GeneralSection({ connection }: { connection: Connection }) {
  const t = useMessages();
  const language = useLanguage();
  const id = useId();
  const [failed, setFailed] = useState(false);
  const [login, setLogin] = useState<boolean | null>(null);
  const [loginFailed, setLoginFailed] = useState(false);

  useEffect(() => {
    void followWrapper(connection);
    startAtLogin().then(setLogin, () => setLogin(null));
  }, [connection]);

  return (
    <>
      <div className="settings-field">
        <label htmlFor={id} className="with-icon">
          <Languages size={14} aria-hidden />
          {t.language}
        </label>
        <select
          id={id}
          value={language}
          onChange={async (event) => {
            const picked = event.currentTarget.value as Language;
            setFailed(!(await pickLanguage(connection, picked)));
          }}
        >
          {(Object.entries(LANGUAGES) as [Language, string][]).map(([code, name]) => (
            <option key={code} value={code} lang={code}>
              {name}
            </option>
          ))}
        </select>
        {failed ? (
          <p className="settings-note settings-note-failed" role="status">
            {t.languageNotKept}
          </p>
        ) : null}
      </div>
      <div className="settings-field">
        <label className="settings-inline">
          <input
            type="checkbox"
            checked={login === true}
            disabled={login === null}
            onChange={async (event) => {
              const now = await setStartAtLogin(event.currentTarget.checked).catch(() => null);
              setLoginFailed(now === null);
              if (now !== null) setLogin(now);
            }}
          />
          <Power size={14} aria-hidden />
          {t.loginTitle}
        </label>
        {loginFailed ? (
          <p className="settings-note settings-note-failed" role="status">
            {t.accessLoginFailed}
          </p>
        ) : null}
      </div>
    </>
  );
}
