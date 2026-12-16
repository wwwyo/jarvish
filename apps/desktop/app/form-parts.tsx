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

export interface Choice {
  value: string;
  label: string;
  disabled?: boolean;
}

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
