import { Button } from '@ui-sdk/react/button';
import { Textarea } from '@ui-sdk/react/textarea';
import { Brain, FolderInput } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { LabeledField, SelectField } from './form-parts.tsx';
import { useMessages } from './i18n/index.ts';
import { KeptText } from './SettingsAssistant.tsx';
import {
  bringIntoMemory,
  type Connection,
  type MemoryView,
  readMemory,
  setDreamHour,
  setMemoryDir,
} from './wrapper.ts';

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const OFF = 'off';
const RUNNING_READ_MS = 3000;

export function MemorySection({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [view, setView] = useState<MemoryView | null | 'failed'>(null);
  const [saving, setSaving] = useState(false);
  const [notKept, setNotKept] = useState(false);
  const [dirProblem, setDirProblem] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [bringing, setBringing] = useState(false);
  const [imported, setImported] = useState<{ lines: string[]; failed: boolean } | null>(null);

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

  const move = async (dir: string) => {
    const answer = await setMemoryDir(connection, dir);
    changes.current += 1;
    if (answer && 'error' in answer) setDirProblem(t.memoryRefused(answer.error));
    else if (answer) {
      setDirProblem(null);
      setView(answer);
    } else {
      setDirProblem(t.setupNotKept);
      reread();
    }
  };

  const bringIn = async () => {
    const asked = prompt.trim();
    if (!asked) return;
    setBringing(true);
    const answer = await bringIntoMemory(connection, asked);
    setBringing(false);
    changes.current += 1;
    if (answer && 'error' in answer) setImported({ lines: [t.memoryRefused(answer.error)], failed: true });
    else if (answer) {
      setView(answer);
      const each = answer.imported ?? [];
      const failed = each.some((one) => 'error' in one);
      if (!failed) setPrompt('');
      const lines = each.map((one) =>
        'error' in one ? `${one.path}: ${t.memoryRefused(one.error)}` : t.memoryImportStarted(one.path, one.documents),
      );
      const nothing = each.every((one) => 'documents' in one && one.documents === 0);
      setImported({ lines: nothing ? [t.memoryImportNothing] : lines, failed });
    } else {
      setImported({ lines: [t.setupNotKept], failed: true });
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
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void bringIn();
        }}
      >
        <LabeledField
          label={
            <>
              <FolderInput size={14} aria-hidden />
              {t.memoryImport}
            </>
          }
          description={
            imported ? (
              <span className={imported.failed ? 'settings-note-failed' : undefined}>
                {imported.lines.map((line) => (
                  <span key={line} className="memory-import-line">
                    {line}
                  </span>
                ))}
              </span>
            ) : undefined
          }
        >
          <Textarea
            value={prompt}
            maxLength={4000}
            rows={3}
            placeholder={t.memoryImportExample}
            aria-label={t.memoryImport}
            disabled={bringing || !view.judges}
            onValueChange={setPrompt}
          />
        </LabeledField>
        <div className="sub-page-foot">
          <Button type="submit" data-variant="solid" disabled={bringing || !view.judges || prompt.trim() === ''}>
            {t.memoryImportGo}
          </Button>
        </div>
      </form>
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
    </div>
  );
}
