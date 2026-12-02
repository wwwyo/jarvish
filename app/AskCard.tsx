// A question Jarvis waits on: a permission (allow or not) or Claude's own multiple-choice question. Answered
// by a click here, or by words (typed below, or spoken to the voice). Whichever comes first closes it.
import { Button } from '@ui-sdk/react/button';
import { useState } from 'react';
import type { OpenAsk } from './conversation.ts';
import { useMessages } from './i18n/index.ts';

export function AskCard({ ask, onAnswer }: { ask: OpenAsk; onAnswer: (choice: string) => Promise<boolean> }) {
  const t = useMessages();
  const [sending, setSending] = useState(false);
  const pick = async (choice: string) => {
    setSending(true);
    try {
      await onAnswer(choice);
    } finally {
      setSending(false);
    }
  };
  return (
    <section className={`ask ask-${ask.kind}`} aria-label={t.askLabel}>
      <p className="ask-label">{ask.kind === 'permission' ? t.askPermission : t.askQuestion}</p>
      <p className="ask-question">{ask.question}</p>
      {/* Jarvis's sentence above is its own words; this is what will really run, to compare against it. */}
      {ask.detail ? <pre className="ask-detail">{ask.detail}</pre> : null}
      <div className="ask-options">
        {ask.options.map((option, index) => (
          <Button
            key={option.id}
            disabled={sending}
            data-variant={ask.kind === 'permission' && option.id === 'deny' ? 'secondary' : undefined}
            onClick={() => pick(option.id)}
          >
            {ask.kind === 'question'
              ? `${index + 1}. ${option.label}`
              : option.id === 'allow'
                ? t.allowOption
                : option.id === 'deny'
                  ? t.denyOption
                  : option.label}
          </Button>
        ))}
      </div>
      <p className="ask-hint">
        {ask.retry
          ? t.retried(ask.retry.heard, ask.retry.message)
          : ask.kind === 'permission'
            ? t.askPermissionHint
            : t.askQuestionHint}
      </p>
    </section>
  );
}
