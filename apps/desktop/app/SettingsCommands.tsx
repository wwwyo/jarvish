import {
  type Command,
  type CommandAction,
  CUSTOM_KINDS,
  type CustomKind,
  MAX_COMMAND_APP,
  MAX_COMMAND_DESCRIPTION,
  MAX_COMMAND_NAME,
  MAX_COMMAND_SNIPPET,
  MAX_COMMAND_URL,
  MAX_COMMANDS,
  SEND_KEY_LABELS,
  SEND_KEYS,
} from '@meow/shared/commands.ts';
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { Textarea } from '@ui-sdk/react/textarea';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import {
  BLANK_DRAFT,
  type CommandDraft,
  commandOf,
  draftOf,
  draftReady,
  isBuiltIn,
  switched,
  withCommand,
  withoutCommand,
} from './commands-form.ts';
import { LabeledField } from './form-parts.tsx';
import { type Messages, useMessages } from './i18n/index.ts';
import { type Connection, readSettings, saveSetting } from './wrapper.ts';

type Editing = { command: Pick<Command, 'id' | 'on'>; draft: CommandDraft } | null;

const KIND_WORDS: Record<CustomKind, { label: keyof Messages; hint: keyof Messages; max: number }> = {
  url: { label: 'commandKindUrl', hint: 'commandUrlHint', max: MAX_COMMAND_URL },
  app: { label: 'commandKindApp', hint: 'commandAppHint', max: MAX_COMMAND_APP },
  snippet: { label: 'commandKindSnippet', hint: 'commandSnippetHint', max: MAX_COMMAND_SNIPPET },
};

function doesText(action: CommandAction, t: Messages): string {
  switch (action.kind) {
    case 'send':
      return t.commandSends(SEND_KEY_LABELS[action.key]);
    case 'url':
      return t.commandOpensUrl(action.url);
    case 'app':
      return t.commandOpensApp(action.app);
    case 'snippet':
      return t.commandTypes(action.text);
  }
}

export function CommandsSection({ connection, shown }: { connection: Connection; shown?: number }) {
  const t = useMessages();
  const [commands, setCommands] = useState<Command[] | 'failed' | null>(null);
  const [editing, setEditing] = useState<Editing>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const saves = useRef(0);

  useEffect(() => {
    let stopped = false;
    const at = saves.current;
    void readSettings(connection).then((read) => {
      if (stopped || saves.current !== at) return;
      setCommands((before) => read?.commands ?? (before === null ? 'failed' : before));
    });
    return () => {
      stopped = true;
    };
  }, [connection, shown]);

  if (commands === null) return null;
  if (commands === 'failed') return <p className="error">{t.commandsUnreadable}</p>;

  const save = async (next: Command[]): Promise<boolean> => {
    setSaving(true);
    saves.current += 1;
    const saved = await saveSetting(connection, 'commands', next);
    saves.current += 1;
    setSaving(false);
    if (saved && 'value' in saved) {
      setCommands(saved.value);
      setRefused(null);
      return true;
    }
    setRefused(saved?.error ?? t.setupNotKept);
    return false;
  };

  return (
    <>
      <p className="settings-sub">{t.commandsNote}</p>
      <ul className="schedule-list row-list" aria-label={t.commandsTitle}>
        {commands.map((command) => (
          <li key={command.id} className="schedule-row" data-off={command.on ? undefined : ''}>
            <Switch
              checked={command.on}
              aria-label={command.name}
              disabled={saving}
              onCheckedChange={(on) => void save(switched(commands, command.id, on))}
            >
              <SwitchThumb />
            </Switch>
            <div className="schedule-row-text">
              <strong>{command.name}</strong>
              <span>{doesText(command.action, t)}</span>
              {command.description ? <span title={command.description}>{command.description}</span> : null}
            </div>
            <Button
              data-variant="ghost"
              className="icon-button"
              aria-label={t.commandEdit(command.name)}
              title={t.commandEdit(command.name)}
              disabled={saving}
              onClick={() => {
                setRefused(null);
                setEditing({ command, draft: draftOf(command) });
              }}
            >
              <Pencil size={14} aria-hidden />
            </Button>
            {isBuiltIn(command) ? null : (
              <Button
                data-variant="ghost"
                className="icon-button"
                aria-label={t.commandRemove(command.name)}
                title={t.commandRemove(command.name)}
                disabled={saving}
                onClick={() => {
                  if (editing?.command.id === command.id) setEditing(null);
                  void save(withoutCommand(commands, command.id));
                }}
              >
                <Trash2 size={14} aria-hidden />
              </Button>
            )}
          </li>
        ))}
      </ul>
      {editing ? (
        <CommandEditor
          key={editing.command.id}
          editing={editing}
          saving={saving}
          refused={refused}
          onSave={async (draft) => {
            const now = commands.find((each) => each.id === editing.command.id);
            const was = { id: editing.command.id, on: now?.on ?? editing.command.on };
            if (await save(withCommand(commands, commandOf(draft, was)))) setEditing(null);
          }}
          onCancel={() => {
            setRefused(null);
            setEditing(null);
          }}
        />
      ) : (
        <>
          {refused ? (
            <p className="settings-note settings-note-failed" role="status">
              {refused}
            </p>
          ) : null}
          <Button
            className="with-icon schedule-add"
            data-variant="ghost"
            disabled={saving || commands.length >= MAX_COMMANDS}
            onClick={() => {
              setRefused(null);
              setEditing({ command: { id: crypto.randomUUID(), on: true }, draft: BLANK_DRAFT });
            }}
          >
            <Plus size={14} aria-hidden />
            {t.commandAdd}
          </Button>
        </>
      )}
    </>
  );
}

function CommandEditor({
  editing,
  saving,
  refused,
  onSave,
  onCancel,
}: {
  editing: NonNullable<Editing>;
  saving: boolean;
  refused: string | null;
  onSave: (draft: CommandDraft) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useMessages();
  const [draft, setDraft] = useState<CommandDraft>(editing.draft);
  const builtIn = isBuiltIn(editing.command);
  const ready = draftReady(draft, builtIn);
  const kind = KIND_WORDS[draft.kind];

  return (
    <form
      className="schedule-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !saving) void onSave(draft);
      }}
    >
      <LabeledField label={t.commandName}>
        <Input
          value={draft.name}
          maxLength={MAX_COMMAND_NAME}
          placeholder={t.commandNameHint}
          onChange={(event) => setDraft({ ...draft, name: event.currentTarget.value })}
        />
      </LabeledField>
      <LabeledField label={t.commandDescription}>
        <Textarea
          value={draft.description}
          rows={2}
          maxLength={MAX_COMMAND_DESCRIPTION}
          placeholder={t.commandDescriptionHint}
          onChange={(event) => setDraft({ ...draft, description: event.currentTarget.value })}
        />
      </LabeledField>
      <fieldset className="schedule-when">
        <legend>{builtIn ? t.commandSendKey : t.commandDoes}</legend>
        <div className="schedule-kind">
          {builtIn
            ? SEND_KEYS.map((key) => (
                <Button
                  key={key}
                  type="button"
                  data-variant="ghost"
                  aria-pressed={draft.key === key}
                  onClick={() => setDraft({ ...draft, key })}
                >
                  {SEND_KEY_LABELS[key]}
                </Button>
              ))
            : CUSTOM_KINDS.map((each) => (
                <Button
                  key={each}
                  type="button"
                  data-variant="ghost"
                  aria-pressed={draft.kind === each}
                  onClick={() => setDraft({ ...draft, kind: each })}
                >
                  {t[KIND_WORDS[each].label] as string}
                </Button>
              ))}
        </div>
        {builtIn ? null : (
          <Input
            className="command-value"
            value={draft.value}
            maxLength={kind.max}
            aria-label={t[kind.label] as string}
            placeholder={t[kind.hint] as string}
            spellCheck={false}
            onChange={(event) => setDraft({ ...draft, value: event.currentTarget.value })}
          />
        )}
      </fieldset>
      {refused ? (
        <p className="settings-note settings-note-failed" role="status">
          {refused}
        </p>
      ) : null}
      <div className="schedule-editor-actions">
        <Button type="button" data-variant="secondary" onClick={onCancel}>
          {t.commandCancel}
        </Button>
        <Button type="submit" disabled={!ready || saving}>
          {t.commandSave}
        </Button>
      </div>
    </form>
  );
}
