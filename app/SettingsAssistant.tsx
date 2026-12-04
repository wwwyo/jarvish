// The assistant's name and how the owner calls it, and the voice's command dictionary. The name is what the windows
// call the assistant and what it calls itself; the calling is how the owner says it aloud. Both are kept in the
// dictionary as ways of calling it (wrapper/voice-commands.ts), and a new one takes the old one's place there. The
// dictionary holds the short phrases the voice acts on itself: a stop phrase ends what the assistant is saying and
// doing, a clear phrase starts the conversation over. It is shown as a table, a row for each command with its phrases
// side by side. Each click is kept at once; the voice reads the dictionary again within moments.
import { Input } from '@ui-sdk/react/input';
import { type ReactNode, useEffect, useState } from 'react';

import { LabeledField } from './form-parts.tsx';
import { changeAssistant, useMessages } from './i18n/index.ts';
import { ChipCell, PhraseRow, PhraseTable, RowHead } from './PhraseTable.tsx';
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

/** The name and the calling, on one card in the settings window's general section. */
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
    <div className="grouped-form assistant-card">
      <KeptText label={t.assistantName} value={view.name} max={MAX_NAME} onKeep={(name) => void keep({ name })} />
      <KeptText
        label={t.assistantCalling}
        description={failed ? <span className="settings-note-failed">{t.setupNotKept}</span> : undefined}
        value={view.calling}
        max={MAX_NAME}
        onKeep={(calling) => void keep({ calling })}
      />
    </div>
  );
}

/** The settings window's section for the voice's command dictionary: a row for each command, its phrases side by side. */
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
  const tagOf = (phrase: string) =>
    same(phrase, view.name) ? t.assistantName : same(phrase, view.calling) ? t.assistantCalling : null;
  const rows: { action: VoiceCommand['action']; name: string; about: string }[] = [
    { action: 'stop', name: t.commandsStop, about: t.commandsStopAbout },
    { action: 'clear', name: t.commandsClear, about: t.commandsClearAbout },
    { action: 'call', name: t.commandsCall, about: t.commandsCallAbout },
  ];

  return (
    <div className="commands">
      <PhraseTable label={t.commandsTitle} head={t.commandsColumnCommand} phrases={t.commandsColumnPhrases}>
        {rows.map((row) => (
          <PhraseRow key={row.action} head={<RowHead name={row.name} about={row.about} />}>
            <ChipCell
              chips={view.commands
                .filter((each) => each.action === row.action)
                .map((each) => ({ text: each.phrase, tag: row.action === 'call' ? tagOf(each.phrase) : null }))}
              max={MAX_PHRASE}
              placeholder={t.commandsAddPlaceholder}
              addLabel={t.commandsAdd(row.name)}
              removeLabel={t.commandsRemove}
              disabled={saving}
              onAdd={([phrase = '']) =>
                fold(phrase) === ''
                  ? Promise.resolve(false)
                  : // A phrase already there moves to this command; each phrase does one thing.
                    keep([
                      ...view.commands.filter((each) => !same(each.phrase, phrase)),
                      { phrase, action: row.action },
                    ])
              }
              onRemove={(phrase) => void keep(view.commands.filter((each) => each.phrase !== phrase))}
            />
          </PhraseRow>
        ))}
      </PhraseTable>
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

/** How the wrapper compares phrases: width and case folded, spaces and punctuation dropped. */
function fold(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}
