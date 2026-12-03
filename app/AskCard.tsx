// A question Jarvis waits on: a permission (allow, always allow for an MCP tool, or not) or Claude's own multiple-choice question. Answered
// by a click here, or by saying the words on a button (the voice never asks for a number). Whichever comes first closes it. The kind
// shows as a mark, not a sentence. The voice needs no mark: Jarvis always listens, and says how to answer.
import { Button } from '@ui-sdk/react/button';
import { Check, CheckCheck, Ear, ShieldQuestion, Sparkles, X } from 'lucide-react';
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
      {/* Jarvis's sentence above is its own words; this is what will really run, to compare against it. */}
      {ask.detail ? <pre className="ask-detail">{ask.detail}</pre> : null}
      <div className="ask-options">
        {ask.options.map((option) =>
          permission && (option.id === 'allow' || option.id === 'always' || option.id === 'deny') ? (
            <Button
              key={option.id}
              disabled={sending}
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
              disabled={sending}
              className="with-icon ask-choice"
              data-variant={permission ? 'secondary' : undefined}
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
