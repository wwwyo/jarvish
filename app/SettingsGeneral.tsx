// The settings window's general section: the language. The owner picks it here, English until they pick
// another, and it is never guessed from what they say. The wrapper keeps it, so Jarvis answers in it and the
// voice reads it, and every window's words follow it at once.
import { useEffect, useId, useState } from 'react';
import { followWrapper, LANGUAGES, type Language, pickLanguage, useLanguage, useMessages } from './i18n/index.ts';
import type { Connection } from './wrapper.ts';

export function GeneralSection({ connection }: { connection: Connection }) {
  const t = useMessages();
  const language = useLanguage();
  const id = useId();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    void followWrapper(connection);
  }, [connection]);

  return (
    <div className="settings-field">
      <label htmlFor={id}>{t.language}</label>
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
      <p className="settings-sub">{t.languageAbout}</p>
      {failed ? (
        <p className="settings-note settings-note-failed" role="status">
          {t.languageNotKept}
        </p>
      ) : null}
    </div>
  );
}
