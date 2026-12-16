import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { Plus, X } from 'lucide-react';
import { type ReactNode, useState } from 'react';

export interface Chip {
  text: string;
}

export function PhraseTable({
  label,
  head,
  phrases,
  children,
}: {
  label: string;
  head: string;
  phrases: string[];
  children: ReactNode;
}) {
  return (
    <table className="phrase-table" aria-label={label}>
      <thead>
        <tr>
          <th scope="col">{head}</th>
          {phrases.map((each) => (
            <th key={each} scope="col">
              {each}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

export function PhraseRow({ head, cells }: { head: ReactNode; cells: ReactNode[] }) {
  return (
    <tr>
      <th scope="row">{head}</th>
      {cells.map((cell, index) => (
        <td key={index}>{cell}</td>
      ))}
    </tr>
  );
}

export function ChipCell({
  chips,
  placeholder,
  addLabel,
  removeLabel,
  disabled,
  split = (text) => [text],
  onAdd,
  onRemove,
}: {
  chips: Chip[];
  placeholder: string;
  addLabel: string;
  removeLabel: (text: string) => string;
  disabled: boolean;
  split?: (text: string) => string[];
  onAdd: (phrases: string[]) => Promise<boolean>;
  onRemove: (text: string) => void;
}) {
  const [text, setText] = useState('');
  const typed = split(text.trim()).filter((each) => each !== '');
  const add = async () => {
    if (disabled || typed.length === 0) return;
    const sent = text;
    if (await onAdd(typed)) setText((now) => (now === sent ? '' : now));
  };
  return (
    <div className="chip-cell">
      {chips.map((chip) => (
        <RemovableChip
          key={chip.text}
          text={chip.text}
          removeLabel={removeLabel(chip.text)}
          disabled={disabled}
          onRemove={() => onRemove(chip.text)}
        />
      ))}
      <span className="chip-add">
        <Input
          value={text}
          placeholder={placeholder}
          aria-label={addLabel}
          onChange={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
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

export function RemovableChip({
  text,
  removeLabel,
  disabled,
  onRemove,
}: {
  text: string;
  removeLabel: string;
  disabled: boolean;
  onRemove: () => void;
}) {
  return (
    <span className="phrase-chip">
      <span className="phrase-chip-text">{text}</span>
      <Button
        type="button"
        className="chip-remove"
        aria-label={removeLabel}
        title={removeLabel}
        disabled={disabled}
        onClick={onRemove}
      >
        <X size={11} aria-hidden />
      </Button>
    </span>
  );
}
