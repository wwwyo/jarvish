// Small pieces the first-run steps and the settings window share, each made of UI SDK parts: a labelled field, a
// menu to pick one of a few values, and a section that opens to add something. Their look is web.css's, with the
// tokens set in styles.css.
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/react/collapsible';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectTrigger,
  SelectValue,
} from '@ui-sdk/react/select';
import type { ReactNode } from 'react';

/** A field with its label; a UI SDK control inside it (Input, Textarea, Select) is tied to the label by the field. */
export function LabeledField({
  label,
  description,
  children,
}: {
  label: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Field className="form-field">
      <FieldLabel>{label}</FieldLabel>
      {children}
      {description ? <FieldDescription>{description}</FieldDescription> : null}
    </Field>
  );
}

/** One of the values a menu offers. */
export interface Choice {
  value: string;
  label: string;
  disabled?: boolean;
}

/** A menu to pick one value, in a field with its label. A pick of the value already chosen does nothing. */
export function SelectField({
  label,
  value,
  choices,
  onPick,
  disabled = false,
  description,
}: {
  label: ReactNode;
  value: string;
  choices: readonly Choice[];
  onPick: (value: string) => void;
  disabled?: boolean;
  description?: ReactNode;
}) {
  return (
    <LabeledField label={label} description={description}>
      <Select
        items={[...choices]}
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (typeof next === 'string' && next !== value) onPick(next);
        }}
      >
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {choices.map((choice) => (
            <SelectItem key={choice.value} value={choice.value} disabled={choice.disabled}>
              {choice.label}
              <SelectItemIndicator />
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </LabeledField>
  );
}

/** A closed section that opens to a form for adding something. */
export function AddSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Collapsible className="add-section">
      <CollapsibleTrigger>{title}</CollapsibleTrigger>
      <CollapsiblePanel>{children}</CollapsiblePanel>
    </Collapsible>
  );
}
