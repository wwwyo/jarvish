// The settings window's section for what Jarvis always has in front of it: SOUL.md (where it is, to edit), and
// the list of files and MCP resources read at the start of every conversation, in the owner's order. The list
// is kept by the wrapper (/always); each change here saves the whole list. Nothing here is cut to a length:
// a source that wants a limit keeps it itself.
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { ListOrdered, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { AlwaysItem } from '../wrapper/always.ts';
import { useMessages } from './i18n/index.ts';
import { Field, Twice } from './SettingsExtensions.tsx';
import { type AlwaysView, type Connection, readAlways, saveAlways } from './wrapper.ts';

/** The entry as the owner reads it: the file, or the resource and its server. */
function labelOf(item: AlwaysItem): string {
  return 'file' in item ? item.file : `${item.uri} (${item.server})`;
}

function keyOf(item: AlwaysItem): string {
  return 'file' in item ? `file:${item.file}` : `mcp:${item.server}:${item.uri}`;
}

export function AlwaysSection({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [view, setView] = useState<AlwaysView | null>(null);
  const [note, setNote] = useState<{ text: string; failed: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await readAlways(connection));
    } catch (error) {
      console.warn('[jarvis] always:', error);
      setNote({ text: t.settingsUnreadable, failed: true });
    }
  }, [connection, t]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: shown only says when to read again
  useEffect(() => {
    void load();
  }, [load, shown]);

  const save = async (items: AlwaysItem[]): Promise<boolean> => {
    try {
      const answer = await saveAlways(connection, items);
      if ('items' in answer) {
        setView((now) => (now ? { ...now, items: answer.items, broken: undefined } : now));
        setNote({ text: t.alwaysSaved, failed: false });
        return true;
      }
      setNote({ text: 'error' in answer ? answer.error : t.changeFailed(answer.status), failed: true });
    } catch (error) {
      console.warn('[jarvis] always:', error);
      setNote({ text: t.failed, failed: true });
    }
    return false;
  };

  if (!view) {
    return note ? (
      <p className="settings-note settings-note-failed">{note.text}</p>
    ) : (
      <p className="settings-empty">{t.loading}</p>
    );
  }
  const items = view.items;
  const move = (index: number, by: number) => {
    const next = [...items];
    const [item] = next.splice(index, 1);
    if (item) next.splice(index + by, 0, item);
    void save(next);
  };

  return (
    <>
      <p className="settings-sub">{t.appliesNext}</p>
      {note ? (
        <p className={note.failed ? 'settings-note settings-note-failed' : 'settings-note'} role="status">
          {note.text}
        </p>
      ) : null}
      <section className="settings-group" aria-labelledby="always-soul">
        <h3 id="always-soul" className="with-icon">
          <Sparkles size={15} aria-hidden />
          {t.soulTitle}
        </h3>
        <code className="settings-where">{view.soul}</code>
      </section>
      <section className="settings-group" aria-labelledby="always-list">
        <h3 id="always-list" className="with-icon">
          <ListOrdered size={15} aria-hidden />
          {t.alwaysList}
        </h3>
        {view.broken ? <p className="settings-note settings-note-failed">{view.broken}</p> : null}
        {items.length === 0 ? <p className="settings-empty">{t.none}</p> : null}
        <ol className="settings-list">
          {items.map((item, index) => (
            <li key={keyOf(item)} className="settings-row">
              <code>{labelOf(item)}</code>
              <span className="settings-inline">
                <Button
                  type="button"
                  data-variant="secondary"
                  aria-label={t.moveUp(labelOf(item))}
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  ↑
                </Button>
                <Button
                  type="button"
                  data-variant="secondary"
                  aria-label={t.moveDown(labelOf(item))}
                  disabled={index === items.length - 1}
                  onClick={() => move(index, 1)}
                >
                  ↓
                </Button>
                <Twice
                  label={t.remove}
                  again={t.removeAgain}
                  onPress={() => save(items.filter((_, at) => at !== index))}
                />
              </span>
            </li>
          ))}
        </ol>
        <AddFile onAdd={(file) => save([...items, { file }])} />
        <AddResource servers={view.servers} onAdd={(server, uri) => save([...items, { server, uri }])} />
      </section>
    </>
  );
}

function AddFile({ onAdd }: { onAdd: (file: string) => Promise<boolean> }) {
  const t = useMessages();
  const [file, setFile] = useState('');
  return (
    <details className="settings-add">
      <summary>{t.alwaysAddFile}</summary>
      <form
        className="settings-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (file.trim() && (await onAdd(file.trim()))) setFile('');
        }}
      >
        <Field label={t.alwaysFile}>
          {(id) => <Input id={id} value={file} onValueChange={setFile} placeholder="~/notes/me.md" />}
        </Field>
        <Button type="submit" disabled={!file.trim()}>
          {t.add}
        </Button>
      </form>
    </details>
  );
}

function AddResource({
  servers,
  onAdd,
}: {
  servers: string[];
  onAdd: (server: string, uri: string) => Promise<boolean>;
}) {
  const t = useMessages();
  const [server, setServer] = useState('');
  const [uri, setUri] = useState('');
  const picked = server || servers[0] || '';
  return (
    <details className="settings-add">
      <summary>{t.alwaysAddResource}</summary>
      {servers.length === 0 ? (
        <p className="settings-sub">{t.alwaysNoServers}</p>
      ) : (
        <form
          className="settings-form"
          onSubmit={async (event) => {
            event.preventDefault();
            if (picked && uri.trim() && (await onAdd(picked, uri.trim()))) setUri('');
          }}
        >
          <Field label={t.alwaysServer}>
            {(id) => (
              <select id={id} value={picked} onChange={(event) => setServer(event.currentTarget.value)}>
                {servers.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={t.alwaysUri}>
            {(id) => <Input id={id} value={uri} onValueChange={setUri} placeholder="memory:///USER.md" />}
          </Field>
          <Button type="submit" disabled={!uri.trim()}>
            {t.add}
          </Button>
        </form>
      )}
    </details>
  );
}
