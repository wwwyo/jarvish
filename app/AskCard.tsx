import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from '@ui-sdk/react/password-input';
import { Check, CheckCheck, Ear, Eye, EyeOff, ShieldQuestion, Sparkles, X } from 'lucide-react';
import { useState } from 'react';

import { DENY, formValues } from '../wrapper/answers.ts';
import type { AskField } from '../wrapper/events.ts';
import type { OpenAsk } from './conversation.ts';
import { useMessages } from './i18n/index.ts';

export function AskCard({
  ask,
  onAnswer,
  onTyping,
}: {
  ask: OpenAsk;
  onAnswer: (choice: string, values?: Record<string, string>) => Promise<boolean>;
  onTyping?: () => void;
}) {
  const t = useMessages();
  const [sending, setSending] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const fields = ask.fields ?? [];
  const sends = (choice: string) => fields.length > 0 && choice !== DENY;
  const ready =
    fields.length === 0 || formValues(ask, ask.options.find((option) => sends(option.id))?.id ?? DENY, values) !== null;
  const pick = async (choice: string) => {
    setSending(true);
    try {
      if (!sends(choice)) await onAnswer(choice);
      else if (await onAnswer(choice, values)) setValues({});
    } finally {
      setSending(false);
    }
  };
  const permission = ask.kind === 'permission';
  const Kind = permission ? ShieldQuestion : Sparkles;
  return (
    <section className={`ask ask-${ask.kind}`} aria-label={t.askLabel}>
      <div className="ask-head">
        <span className="ask-kind" role="img" aria-label={permission ? t.askPermission : t.askQuestion}>
          <Kind size={16} aria-hidden />
        </span>
        <p className="ask-question">{ask.question}</p>
      </div>
      {ask.detail ? <pre className="ask-detail">{ask.detail}</pre> : null}
      {fields.length > 0 ? (
        <form
          className="ask-fields"
          onPointerDownCapture={onTyping}
          onFocusCapture={onTyping}
          onSubmit={(event) => {
            event.preventDefault();
            const send = ask.options.find((option) => sends(option.id));
            if (send && ready && !sending) void pick(send.id);
          }}
        >
          {fields.map((field) => (
            <AskFieldInput
              key={field.id}
              field={field}
              value={values[field.id] ?? ''}
              disabled={sending}
              onChange={(value) => setValues((before) => ({ ...before, [field.id]: value }))}
            />
          ))}
          <button type="submit" hidden aria-hidden tabIndex={-1} />
        </form>
      ) : null}
      <div className="ask-options">
        {ask.options.map((option) =>
          permission && (option.id === 'allow' || option.id === 'always' || option.id === 'deny') ? (
            <Button
              key={option.id}
              disabled={sending || (sends(option.id) && !ready)}
              className="with-icon"
              data-variant={option.id === 'allow' ? undefined : 'secondary'}
              onClick={() => pick(option.id)}
            >
              {option.id === 'allow' ? (
                <Check size={14} aria-hidden />
              ) : option.id === 'always' ? (
                <CheckCheck size={14} aria-hidden />
              ) : (
                <X size={14} aria-hidden />
              )}
              {option.id === 'allow' ? t.allowOption : option.id === 'always' ? t.alwaysOption : t.denyOption}
            </Button>
          ) : (
            <Button
              key={option.id}
              disabled={sending || (sends(option.id) && !ready)}
              className="with-icon ask-choice"
              data-variant={permission || (fields.length > 0 && option.id === DENY) ? 'secondary' : undefined}
              onClick={() => pick(option.id)}
            >
              {option.label}
            </Button>
          ),
        )}
      </div>
      {ask.retry ? (
        <p className="ask-hint with-icon">
          <Ear size={13} aria-hidden />
          {t.retried(ask.retry.heard, ask.retry.message)}
        </p>
      ) : null}
    </section>
  );
}

function AskFieldInput({
  field,
  value,
  disabled,
  onChange,
}: {
  field: AskField;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const t = useMessages();
  return (
    <Field className="ask-field" name={field.id}>
      <FieldLabel>{field.label}</FieldLabel>
      {field.type === 'secret' ? (
        <PasswordInput value={value} onValueChange={onChange} disabled={disabled} autoComplete="off">
          <PasswordInputControl spellCheck={false} />
          <PasswordInputToggle aria-label={t.showValue}>
            {(state) => (state.visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />)}
          </PasswordInputToggle>
        </PasswordInput>
      ) : field.type === 'choice' ? (
        <div className="ask-field-choices" role="radiogroup" aria-label={field.label}>
          {(field.choices ?? []).map((choice) => (
            <Button
              key={choice.id}
              type="button"
              role="radio"
              aria-checked={value === choice.id}
              disabled={disabled}
              data-variant={value === choice.id ? undefined : 'secondary'}
              onClick={() => onChange(value === choice.id && !field.required ? '' : choice.id)}
            >
              {choice.label}
            </Button>
          ))}
        </div>
      ) : (
        <Input
          value={value}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          inputMode={field.type === 'number' ? 'decimal' : undefined}
          onValueChange={onChange}
        />
      )}
      {field.hint ? <FieldDescription>{field.hint}</FieldDescription> : null}
    </Field>
  );
}
