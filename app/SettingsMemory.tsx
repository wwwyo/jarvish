import { Brain } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { SelectField } from './form-parts.tsx';
import { useMessages } from './i18n/index.ts';
import { MemoryContents } from './MemoryContents.tsx';
import { KeptText } from './SettingsAssistant.tsx';
import { type Connection, type MemoryRefused, type MemoryView, readMemory, saveSetting } from './wrapper.ts';

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const OFF = 'off';
const RUNNING_READ_MS = 3000;
const REFUSALS: readonly MemoryRefused[] = ['not-absolute', 'dreaming', 'unusable'];

function isRefused(error: string): error is MemoryRefused {
  return REFUSALS.some((refusal) => refusal === error);
}

export function MemorySection({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [view, setView] = useState<MemoryView | null | 'failed'>(null);
  const [saving, setSaving] = useState(false);
  const [notKept, setNotKept] = useState(false);
  const [dirProblem, setDirProblem] = useState<string | null>(null);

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
  const running = view !== null && view !== 'failed' && view.running;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(reread, RUNNING_READ_MS);
    return () => clearInterval(timer);
  }, [reread, running]);

  if (view === null) return <p className="settings-empty">{t.settingsConnecting}</p>;
  if (view === 'failed') return <p className="settings-empty">{t.memoryUnreadable}</p>;

  const pick = async (picked: string) => {
    setSaving(true);
    const saved = await saveSetting(connection, 'dream_hour', picked === OFF ? null : Number(picked));
    const answer = saved && 'value' in saved ? await readMemory(connection) : null;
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

  const move = async (dir: string) => {
    const saved = await saveSetting(connection, 'memory_folder', dir);
    const answer = saved && 'value' in saved ? await readMemory(connection) : null;
    changes.current += 1;
    if (saved && 'error' in saved)
      setDirProblem(isRefused(saved.error) ? t.memoryRefused(saved.error) : t.setupNotKept);
    else if (answer) {
      setDirProblem(null);
      setView(answer);
    } else {
      setDirProblem(t.setupNotKept);
      reread();
    }
  };

  const choices = [
    ...HOURS.map((hour) => ({ value: String(hour), label: t.memoryHour(hour) })),
    { value: OFF, label: t.memoryHour(null) },
  ];
  return (
    <div className="settings-group">
      <KeptText
        label={
          <>
            <Brain size={14} aria-hidden />
            {t.memoryFolder}
          </>
        }
        description={dirProblem ? <span className="settings-note-failed">{dirProblem}</span> : undefined}
        value={view.dir}
        max={4096}
        onKeep={(dir) => void move(dir)}
      />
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
      ) : view.lastDream ? (
        <p className="settings-note">{t.memoryLastDream(view.lastDream)}</p>
      ) : null}
      {notKept ? (
        <p className="settings-note settings-note-failed" role="status">
          {t.setupNotKept}
        </p>
      ) : null}
      <MemoryContents connection={connection} again={`${shown}:${view.dir}:${view.lastDream ?? ''}`} />
    </div>
  );
}
