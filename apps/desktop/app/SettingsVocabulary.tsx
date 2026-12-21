import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { EarOff, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useMessages } from './i18n/index.ts';
import { PhraseRow, PhraseTable } from './PhraseTable.tsx';
import { heardWords } from './voice-words.ts';
import { changeVocabulary, type Connection, readAssistant, readVocabulary, type VocabularyWord } from './wrapper.ts';

const MAX_WORD = 40;
const KANA = /^[ぁ-ゖァ-ヺー・]+$/u;

export function isReading(text: string): boolean {
  return text === '' || (text.length <= MAX_WORD && KANA.test(text));
}

function entry(word: string, reading: string): VocabularyWord {
  return reading === '' ? { word } : { word, reading };
}

export function VocabularySection({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [words, setWords] = useState<VocabularyWord[] | null | 'failed'>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [word, setWord] = useState('');
  const [reading, setReading] = useState('');
  const [calling, setCalling] = useState('');
  const [rowNotKana, setRowNotKana] = useState<string | null>(null);

  const changes = useRef(0);
  const reread = useCallback(() => {
    const at = changes.current;
    void readVocabulary(connection).then((found) => {
      if (changes.current === at) setWords(found ?? 'failed');
    });
    void readAssistant(connection).then((assistant) => setCalling(assistant?.calling ?? ''));
  }, [connection]);
  useEffect(() => {
    void shown;
    reread();
  }, [reread, shown]);

  if (words === null) return null;
  if (words === 'failed') return <p className="error">{t.vocabularyUnreadable}</p>;

  const change = async (what: Parameters<typeof changeVocabulary>[1]): Promise<boolean> => {
    setSaving(true);
    const kept = await changeVocabulary(connection, what);
    setSaving(false);
    setFailed(kept === null);
    if (kept) {
      changes.current += 1;
      setWords(kept);
      setRowNotKana(null);
    } else reread();
    return kept !== null;
  };
  const typedReading = reading.trim();
  const notKana = !isReading(typedReading);
  const unheard = new Set(heardWords(words, calling).unheard);
  const add = async () => {
    const typed = word.trim();
    if (saving || !typed || notKana) return;
    if (await change({ put: entry(typed, typedReading) })) {
      setWord('');
      setReading('');
    }
  };
  const onEnter = (event: { key: string; nativeEvent: { isComposing: boolean } }) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) void add();
  };

  const read = async (word: string, typed: string): Promise<boolean> => {
    const kana = isReading(typed);
    setRowNotKana(kana ? null : word);
    return kana && change({ put: entry(word, typed) });
  };

  return (
    <div className="vocabulary">
      <PhraseTable label={t.vocabularyTitle} head={t.vocabularyWord} phrases={[t.vocabularyReading]}>
        {words.map((each) => (
          <PhraseRow
            key={each.word}
            head={
              <span className="phrase-head phrase-head-word">
                <CellText
                  className="phrase-word"
                  value={each.word}
                  label={t.vocabularyWordOf(each.word)}
                  disabled={saving}
                  onCommit={(typed) => change({ put: { ...each, word: typed }, was: each.word })}
                />
                {unheard.has(each.word) ? (
                  <span
                    className="vocabulary-unheard"
                    role="img"
                    aria-label={t.vocabularyUnheard}
                    title={t.vocabularyUnheard}
                  >
                    <EarOff size={12} aria-hidden />
                  </span>
                ) : null}
                <Button
                  type="button"
                  className="chip-remove"
                  aria-label={t.vocabularyRemove(each.word)}
                  title={t.vocabularyRemove(each.word)}
                  disabled={saving}
                  onClick={() => void change({ remove: each.word })}
                >
                  <X size={11} aria-hidden />
                </Button>
              </span>
            }
            cells={[
              <CellText
                key="reading"
                className="phrase-reading"
                value={each.reading ?? ''}
                label={t.vocabularyReadingOf(each.word)}
                disabled={saving}
                canEmpty
                onCommit={(typed) => read(each.word, typed)}
              />,
            ]}
          />
        ))}
        <tr className="phrase-new">
          <th scope="row">
            <Input
              value={word}
              maxLength={MAX_WORD}
              placeholder={t.vocabularyNewWord}
              aria-label={t.vocabularyWord}
              disabled={saving}
              onChange={(event) => setWord(event.currentTarget.value)}
              onKeyDown={onEnter}
            />
          </th>
          <td>
            <span className="chip-add chip-add-wide">
              <Input
                value={reading}
                maxLength={MAX_WORD}
                placeholder={t.vocabularyReading}
                aria-label={t.vocabularyReading}
                disabled={saving}
                onChange={(event) => setReading(event.currentTarget.value)}
                onKeyDown={onEnter}
              />
              <Button
                type="button"
                className="chip-add-button"
                aria-label={t.vocabularyAdd}
                title={t.vocabularyAdd}
                disabled={saving || word.trim() === '' || notKana}
                onClick={() => void add()}
              >
                <Plus size={13} aria-hidden />
              </Button>
            </span>
          </td>
        </tr>
      </PhraseTable>
      {notKana || rowNotKana !== null ? (
        <p className="error" role="status">
          {t.vocabularyNotKana(MAX_WORD)}
        </p>
      ) : null}
      {failed ? (
        <p className="error" role="status">
          {t.setupNotKept}
        </p>
      ) : null}
    </div>
  );
}

function CellText({
  className,
  value,
  label,
  disabled,
  canEmpty = false,
  onCommit,
}: {
  className: string;
  value: string;
  label: string;
  disabled: boolean;
  canEmpty?: boolean;
  onCommit: (typed: string) => Promise<boolean>;
}) {
  const [text, setText] = useState(value);
  const putBack = useRef(false);
  useEffect(() => setText(value), [value]);
  const done = async () => {
    if (putBack.current) {
      putBack.current = false;
      return setText(value);
    }
    const typed = text.trim();
    if ((!typed && !canEmpty) || typed === value) return setText(value);
    if (!(await onCommit(typed))) setText(value);
  };
  return (
    <Input
      className={className}
      value={text}
      maxLength={MAX_WORD}
      aria-label={label}
      disabled={disabled}
      spellCheck={false}
      onChange={(event) => setText(event.currentTarget.value)}
      onBlur={() => void done()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          putBack.current = true;
          event.currentTarget.blur();
        }
      }}
    />
  );
}
