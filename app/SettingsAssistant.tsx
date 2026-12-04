// The assistant's name and how the owner calls it, and the voice's command dictionary. The name is what the windows
// call the assistant and what it calls itself; the calling is how the owner says it aloud. Both are kept in the
// dictionary as ways of calling it (wrapper/voice-commands.ts), and a new one takes the old one's place there. The
// dictionary holds the short phrases the voice acts on itself: a stop phrase ends what the assistant is saying and
// doing. Each click is kept at once; the voice reads the dictionary again within moments.
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { AtSign, Eraser, Hand, Plus, X } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';

import { LabeledField } from './form-parts.tsx';
import { changeAssistant, type Messages, useMessages } from './i18n/index.ts';
import { Twice } from './SettingsConnectors.tsx';
import { type AssistantView, type Connection, readAssistant, type VoiceCommand } from './wrapper.ts';

/** The longest name or phrase the wrapper keeps. */
const MAX_NAME = 30;
const MAX_PHRASE = 40;

/** Reads the assistant from the wrapper, again each time `shown` changes. */
export function useAssistant(connection: Connection, shown = 0) {
  const [view, setView] = useState<AssistantView | null | 'failed'>(null);
  useEffect(() => {
    void shown;
    let stopped = false;
    readAssistant(connection).then((found) => {
      if (!stopped) setView(found ?? 'failed');
    });
    return () => {
      stopped = true;
    };
  }, [connection, shown]);
  return [view, setView] as const;
}

/**
 * A text field kept when the owner leaves it or presses Return, so nothing half typed is kept while they type.
 * Empty goes back to what was kept.
 */
export function KeptText({
  label,
  description,
  value,
  max,
  onKeep,
}: {
  label: ReactNode;
  description?: ReactNode;
  value: string;
  max: number;
  onKeep: (next: string) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const keep = () => {
    const next = text.trim();
    if (!next) setText(value);
    else if (next !== value) onKeep(next);
  };
  return (
    <LabeledField label={label} description={description}>
      <Input
        value={text}
        maxLength={max}
        onChange={(event) => setText(event.currentTarget.value)}
        onBlur={keep}
        onKeyDown={(event) => {
          if (event.key === 'Enter') keep();
        }}
      />
    </LabeledField>
  );
}

/** The name and the calling, for the settings window's general section. */
export function AssistantFields({ connection, shown }: { connection: Connection; shown?: number }) {
  const t = useMessages();
  const [view, setView] = useAssistant(connection, shown);
  const [failed, setFailed] = useState(false);
  if (view === null) return null;
  if (view === 'failed') return <p className="error">{t.assistantUnreadable}</p>;
  const keep = async (change: { name: string } | { calling: string }) => {
    const kept = await changeAssistant(connection, change);
    setFailed(kept === null);
    if (kept) setView(kept);
  };
  return (
    <>
      <KeptText
        label={t.assistantName}
        description={t.assistantNameAbout}
        value={view.name}
        max={MAX_NAME}
        onKeep={(name) => void keep({ name })}
      />
      <KeptText
        label={t.assistantCalling}
        description={failed ? <span className="settings-note-failed">{t.setupNotKept}</span> : t.assistantCallingAbout}
        value={view.calling}
        max={MAX_NAME}
        onKeep={(calling) => void keep({ calling })}
      />
    </>
  );
}

/** The settings window's section for the voice's command dictionary. */
export function CommandsSection({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [view, setView] = useAssistant(connection, shown);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  if (view === null) return <p className="settings-empty">{t.loading}</p>;
  if (view === 'failed') return <p className="error">{t.assistantUnreadable}</p>;

  const keep = async (commands: VoiceCommand[]): Promise<boolean> => {
    setSaving(true);
    const kept = await changeAssistant(connection, { commands });
    setSaving(false);
    setFailed(kept === null);
    if (kept) setView(kept);
    return kept !== null;
  };
  const same = (a: string, b: string) => fold(a) === fold(b);
  const add = (action: VoiceCommand['action'], phrase: string) =>
    // A phrase already there moves to this kind; each phrase does one thing.
    keep([...view.commands.filter((each) => !same(each.phrase, phrase)), { phrase, action }]);
  const remove = (gone: VoiceCommand) => void keep(view.commands.filter((each) => each !== gone));

  return (
    <div className="commands">
      <p className="settings-note">{t.commandsAbout}</p>
      <CommandGroup
        t={t}
        title={t.commandsStop}
        about={t.commandsStopAbout}
        icon={<Hand size={14} aria-hidden />}
        commands={view.commands.filter((each) => each.action === 'stop')}
        disabled={saving}
        onAdd={(phrase) => add('stop', phrase)}
        onRemove={remove}
      />
      <CommandGroup
        t={t}
        title={t.commandsClear}
        about={t.commandsClearAbout}
        icon={<Eraser size={14} aria-hidden />}
        commands={view.commands.filter((each) => each.action === 'clear')}
        disabled={saving}
        onAdd={(phrase) => add('clear', phrase)}
        onRemove={remove}
      />
      <CommandGroup
        t={t}
        title={t.commandsCall}
        about={t.commandsCallAbout}
        icon={<AtSign size={14} aria-hidden />}
        commands={view.commands.filter((each) => each.action === 'call')}
        tagOf={(phrase) =>
          same(phrase, view.name) ? t.assistantName : same(phrase, view.calling) ? t.assistantCalling : null
        }
        disabled={saving}
        onAdd={(phrase) => add('call', phrase)}
        onRemove={remove}
      />
      <div className="sub-page-foot">
        <Twice
          label={t.commandsReset}
          again={t.commandsResetAgain}
          disabled={saving}
          onPress={() => void keep(view.defaults)}
        />
      </div>
      {failed ? (
        <p className="error" role="status">
          {t.setupNotKept}
        </p>
      ) : null}
    </div>
  );
}

function CommandGroup({
  t,
  title,
  about,
  icon,
  commands,
  tagOf,
  disabled,
  onAdd,
  onRemove,
}: {
  t: Messages;
  title: string;
  about: string;
  icon: ReactNode;
  commands: VoiceCommand[];
  tagOf?: (phrase: string) => string | null;
  disabled: boolean;
  /** Keeps the phrase; true once it is kept. */
  onAdd: (phrase: string) => Promise<boolean>;
  onRemove: (command: VoiceCommand) => void;
}) {
  const [text, setText] = useState('');
  const add = async () => {
    const phrase = text.trim();
    // One save at a time: each sends the whole dictionary, so a second one would drop the first's phrase.
    if (disabled || !phrase || fold(phrase) === '') return;
    // The draft stays when it was not kept, and so does anything typed while it was being kept.
    if (await onAdd(phrase)) setText((now) => (now.trim() === phrase ? '' : now));
  };
  return (
    <section className="command-group" aria-label={title}>
      <h3 className="with-icon">
        {icon}
        {title}
      </h3>
      <p className="settings-note">{about}</p>
      <ul className="grouped">
        {commands.map((command) => {
          const tag = tagOf?.(command.phrase) ?? null;
          return (
            <li key={command.phrase} className="grouped-row">
              <span className="list-row-text">{command.phrase}</span>
              {tag ? <span className="list-row-tag">{tag}</span> : null}
              <Button
                type="button"
                className="icon-button"
                aria-label={t.commandsRemove(command.phrase)}
                title={t.commandsRemove(command.phrase)}
                disabled={disabled}
                onClick={() => onRemove(command)}
              >
                <X size={14} aria-hidden />
              </Button>
            </li>
          );
        })}
        <li className="grouped-row command-add">
          <Input
            value={text}
            maxLength={MAX_PHRASE}
            placeholder={t.commandsAddPlaceholder}
            aria-label={t.commandsAdd(title)}
            onChange={(event) => setText(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void add();
            }}
          />
          <Button
            type="button"
            className="icon-button"
            aria-label={t.commandsAdd(title)}
            title={t.commandsAdd(title)}
            disabled={disabled || text.trim() === ''}
            onClick={() => void add()}
          >
            <Plus size={14} aria-hidden />
          </Button>
        </li>
      </ul>
    </section>
  );
}

/** How the wrapper compares phrases: width and case folded, spaces and punctuation dropped. */
function fold(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}
