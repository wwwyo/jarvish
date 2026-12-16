import { Button } from '@ui-sdk/react/button';
import { Check, Copy } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { copyText } from './copy-text.ts';
import type { Messages } from './i18n/index.ts';

export const COPIED_HOLD_MS = 900;

export function SnippetCard({ text, t, onCopied }: { text: string; t: Messages; onCopied?: () => void }) {
  const [copied, setCopied] = useState(false);
  const done = useRef(onCopied);
  done.current = onCopied;
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => {
      setCopied(false);
      done.current?.();
    }, COPIED_HOLD_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <figure className="snippet">
      <pre className="snippet-text">{text}</pre>
      <Button
        type="button"
        className="icon-button snippet-copy"
        aria-label={copied ? t.copied : t.copy}
        title={copied ? t.copied : t.copy}
        onClick={(event) => {
          event.stopPropagation();
          void copyText(text).then((done) => {
            if (done) setCopied(true);
          });
        }}
      >
        {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
      </Button>
    </figure>
  );
}
