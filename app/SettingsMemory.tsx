import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { Brain, FolderInput, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useMessages } from './i18n/index.ts';
import {
  changeMemoryFolders,
  type Connection,
  type MemoryFolderProblem,
  type MemoryView,
  readMemory,
} from './wrapper.ts';

type Change = Parameters<typeof changeMemoryFolders>[1];

export function MemorySection({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [view, setView] = useState<MemoryView | null | 'failed'>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<MemoryFolderProblem | 'not-kept' | null>(null);
  const [typed, setTyped] = useState('');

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

  const change = async (what: Change): Promise<boolean> => {
    setSaving(true);
    const answer = await changeMemoryFolders(connection, what);
    setSaving(false);
    if (answer && 'folders' in answer) {
      changes.current += 1;
      setView(answer);
      setProblem(null);
      return true;
    }
    setProblem(answer ? answer.error : 'not-kept');
    reread();
    return false;
  };
  const add = async () => {
    const path = typed.trim();
    if (saving || path === '') return;
    if (await change({ add: path })) setTyped('');
  };

  const waiting = view.daysWaiting > 0 || view.documentsWaiting > 0;
  return (
    <>
      <div className="settings-group">
        <h3 className="with-icon">
          <Brain size={15} aria-hidden />
          {t.memoryFolder}
        </h3>
        <code className="settings-where">{view.dir}</code>
        {view.dreaming ? (
          <p className="settings-note" role="status">
            {t.memoryDreaming}
          </p>
        ) : waiting ? (
          <p className="settings-note" role="status">
            {t.memoryWaiting(view.daysWaiting, view.documentsWaiting)}
          </p>
        ) : view.lastDream ? (
          <p className="settings-note">{t.memoryLastDream(view.lastDream)}</p>
        ) : null}
      </div>
      <div className="settings-group memory-folders">
        <h3 className="with-icon">
          <FolderInput size={15} aria-hidden />
          {t.memoryImports}
        </h3>
        {view.folders.map((folder) => (
          <FolderRow
            key={folder.path}
            path={folder.path}
            name={folder.name}
            disabled={saving}
            onMove={(path) => change({ before: folder.path, path })}
            onRemove={() => void change({ remove: folder.path })}
          />
        ))}
        <div className="memory-folder-row">
          <Input
            value={typed}
            placeholder={t.memoryNewFolder}
            aria-label={t.memoryImports}
            autoComplete="off"
            spellCheck={false}
            disabled={saving}
            onValueChange={setTyped}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) void add();
            }}
          />
          <Button
            type="button"
            data-variant="solid"
            disabled={saving || typed.trim() === ''}
            onClick={() => void add()}
          >
            {t.add}
          </Button>
        </div>
        {problem ? (
          <p className="settings-note settings-note-failed" role="status">
            {problem === 'not-kept' ? t.setupNotKept : t.memoryProblem(problem)}
          </p>
        ) : null}
      </div>
    </>
  );
}

function FolderRow({
  path,
  name,
  disabled,
  onMove,
  onRemove,
}: {
  path: string;
  name: string;
  disabled: boolean;
  onMove: (path: string) => Promise<boolean>;
  onRemove: () => void;
}) {
  const t = useMessages();
  const [typed, setTyped] = useState(path);
  useEffect(() => setTyped(path), [path]);
  const keep = async () => {
    const next = typed.trim();
    if (next === '' || next === path) {
      setTyped(path);
      return;
    }
    if (!(await onMove(next))) setTyped(path);
  };
  return (
    <div className="memory-folder-row">
      <Input
        value={typed}
        aria-label={t.memoryFolderPath(name)}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        onValueChange={setTyped}
        onBlur={() => void keep()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) void keep();
          if (event.key === 'Escape') setTyped(path);
        }}
      />
      <Button
        type="button"
        data-variant="ghost"
        className="icon-button"
        aria-label={t.memoryRemoveFolder(name)}
        title={t.memoryRemoveFolder(name)}
        disabled={disabled}
        onClick={onRemove}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}
