import { Brain } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { SelectField } from './form-parts.tsx';
import { useMessages } from './i18n/index.ts';
import { type Connection, type MemoryView, readMemory, setDreamHour } from './wrapper.ts';

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const OFF = 'off';

export function MemorySection({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [view, setView] = useState<MemoryView | null | 'failed'>(null);
  const [saving, setSaving] = useState(false);
  const [notKept, setNotKept] = useState(false);

  const changes = useRef(0);
  const reread = useCallback(() => {
    const at = changes.current;
    void readMemory(connection).then((found) => {
      if (changes.current === at) setView(found ?? 'failed');
    });
  }, [connection]);
  useEffect(() => {
    void shown;
    reread();
  }, [reread, shown]);

  if (view === null) return <p className="settings-empty">{t.settingsConnecting}</p>;
  if (view === 'failed') return <p className="settings-empty">{t.memoryUnreadable}</p>;

  const pick = async (picked: string) => {
    setSaving(true);
    const answer = await setDreamHour(connection, picked === OFF ? null : Number(picked));
    setSaving(false);
    changes.current += 1;
    if (answer) {
      setView(answer);
      setNotKept(false);
    } else {
      setNotKept(true);
      reread();
    }
  };

  const choices = [
    ...HOURS.map((hour) => ({ value: String(hour), label: t.memoryHour(hour) })),
    { value: OFF, label: t.memoryHour(null) },
  ];
  return (
    <div className="settings-group">
      <h3 className="with-icon">
        <Brain size={15} aria-hidden />
        {t.memoryFolder}
      </h3>
      <code className="settings-where">{view.dir}</code>
      <SelectField
        label={t.memoryDreamAt}
        value={view.hour === null ? OFF : String(view.hour)}
        choices={choices}
        disabled={saving || !view.judges}
        onPick={(picked) => void pick(picked)}
      />
      {view.running ? (
        <p className="settings-note" role="status">
          {view.importing > 0 ? t.memoryImporting(view.importing) : t.memoryDreaming}
        </p>
      ) : view.daysWaiting > 0 ? (
        <p className="settings-note" role="status">
          {t.memoryWaiting(view.daysWaiting)}
        </p>
      ) : view.lastDream ? (
        <p className="settings-note">{t.memoryLastDream(view.lastDream)}</p>
      ) : null}
      {notKept ? (
        <p className="settings-note settings-note-failed" role="status">
          {t.setupNotKept}
        </p>
      ) : null}
    </div>
  );
}
