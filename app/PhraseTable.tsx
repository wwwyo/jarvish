// A table of the settings window where each row is one thing (a voice command, a word of the vocabulary) and its
// phrases sit side by side in the same row as chips, each with its own remove button, followed by a field that adds
// more. The row grows sideways and wraps, instead of the list growing a line per phrase.
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { Plus, X } from 'lucide-react';
import { type ReactNode, useState } from 'react';

export interface Chip {
  text: string;
  /** A quiet mark after the text (the assistant's name, its calling). */
  tag?: string | null;
}

/** The table and its two column heads; the rows are its children. */
export function PhraseTable({
  label,
  head,
  phrases,
  children,
}: {
  label: string;
  head: string;
  phrases: string;
  children: ReactNode;
}) {
  return (
    <table className="phrase-table" aria-label={label}>
      <thead>
        <tr>
          <th scope="col">{head}</th>
          <th scope="col">{phrases}</th>
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

/** One row: what it is on the left, its phrases on the right. */
export function PhraseRow({ head, children }: { head: ReactNode; children: ReactNode }) {
  return (
    <tr>
      <th scope="row">{head}</th>
      <td>{children}</td>
    </tr>
  );
}

/** The left cell's words: a name, and under it what it does, quieter. */
export function RowHead({ name, about }: { name: ReactNode; about?: ReactNode }) {
  return (
    <span className="phrase-head">
      <strong>{name}</strong>
      {about ? <small>{about}</small> : null}
    </span>
  );
}

/**
 * The phrases as chips, then a field that adds one. `split` turns what was typed into the phrases to add (the
 * vocabulary takes several at once, split at commas); without it the typed text is one phrase.
 */
export function ChipCell({
  chips,
  max,
  placeholder,
  addLabel,
  removeLabel,
  disabled,
  split = (text) => [text],
  onAdd,
  onRemove,
}: {
  chips: Chip[];
  /** The longest text the field takes (left out when it takes several phrases at once). */
  max?: number;
  placeholder: string;
  addLabel: string;
  removeLabel: (text: string) => string;
  disabled: boolean;
  split?: (text: string) => string[];
  /** Keeps the phrases; true once they are kept. */
  onAdd: (phrases: string[]) => Promise<boolean>;
  onRemove: (text: string) => void;
}) {
  const [text, setText] = useState('');
  const typed = split(text.trim()).filter((each) => each !== '');
  const add = async () => {
    // One save at a time: each sends the whole list, so a second one would drop the first's phrase.
    if (disabled || typed.length === 0) return;
    const sent = text;
    // The draft stays when it was not kept, and so does anything typed while it was being kept.
    if (await onAdd(typed)) setText((now) => (now === sent ? '' : now));
  };
  return (
    <div className="chip-cell">
      {chips.map((chip) => (
        <span key={chip.text} className="phrase-chip">
          <span className="phrase-chip-text">{chip.text}</span>
          {chip.tag ? <span className="list-row-tag">{chip.tag}</span> : null}
          <Button
            type="button"
            className="chip-remove"
            aria-label={removeLabel(chip.text)}
            title={removeLabel(chip.text)}
            disabled={disabled}
            onClick={() => onRemove(chip.text)}
          >
            <X size={11} aria-hidden />
          </Button>
        </span>
      ))}
      <span className="chip-add">
        <Input
          value={text}
          maxLength={max}
          placeholder={placeholder}
          aria-label={addLabel}
          onChange={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            // Not while an input method is still choosing the words (Japanese), so Return there only confirms them.
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) void add();
          }}
        />
        <Button
          type="button"
          className="chip-add-button"
          aria-label={addLabel}
          title={addLabel}
          disabled={disabled || typed.length === 0}
          onClick={() => void add()}
        >
          <Plus size={13} aria-hidden />
        </Button>
      </span>
    </div>
  );
}
