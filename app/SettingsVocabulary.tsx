import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { useMessages } from './i18n/index.ts';
import { ChipCell, PhraseRow, PhraseTable } from './PhraseTable.tsx';
import { changeVocabulary, type Connection, readVocabulary, type VocabularyWord } from './wrapper.ts';

const MAX_WORD = 40;
const MAX_WAYS = 20;

type Kind = 'readings' | 'mistakes';
const KINDS: Kind[] = ['readings', 'mistakes'];

export function readingsOf(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[,、，]+/u)
        .map((each) => each.trim())
        .filter((each) => each !== ''),
    ),
  ];
}

export function VocabularySection({ connection, shown }: { connection: Connection; shown: number }) {
  const t = useMessages();
  const [words, setWords] = useState<VocabularyWord[] | null | 'failed'>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [word, setWord] = useState('');
  const [readings, setReadings] = useState('');
  const [mistakes, setMistakes] = useState('');
  const [rowTooMuch, setRowTooMuch] = useState<string | null>(null);

  const changes = useRef(0);
  const reread = () => {
    const at = changes.current;
    void readVocabulary(connection).then((found) => {
      if (changes.current === at) setWords(found ?? 'failed');
    });
  };
  useEffect(() => {
    void shown;
    reread();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- reread reads the connection of this render
  }, [connection, shown]);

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
      setRowTooMuch(null);
    } else reread();
    return kept !== null;
  };
  const overLimit = (list: string[]) => list.length > MAX_WAYS || list.some((each) => each.length > MAX_WORD);
  const typedReadings = readingsOf(readings);
  const typedMistakes = readingsOf(mistakes);
  const tooMuch = overLimit(typedReadings) || overLimit(typedMistakes);
  const add = async () => {
    const typed = word.trim();
    if (saving || !typed || tooMuch) return;
    if (await change({ put: { word: typed, readings: typedReadings, mistakes: typedMistakes } })) {
      setWord('');
      setReadings('');
      setMistakes('');
    }
  };
  const onEnter = (event: { key: string; nativeEvent: { isComposing: boolean } }) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) void add();
  };

  const keep = (entry: VocabularyWord, kind: Kind, list: string[]) => change({ put: { ...entry, [kind]: list } });
  const addTo = async (entry: VocabularyWord, kind: Kind, typed: string[]): Promise<boolean> => {
    const next = [...new Set([...entry[kind], ...typed])];
    const over = overLimit(next);
    setRowTooMuch(over ? entry.word : null);
    return over ? false : keep(entry, kind, next);
  };
  const headOf = { readings: t.vocabularyReadings, mistakes: t.vocabularyMistakes };
  const addToLabel = { readings: t.vocabularyAddReadingTo, mistakes: t.vocabularyAddMistakeTo };

  return (
    <div className="vocabulary">
      <PhraseTable label={t.vocabularyTitle} head={t.vocabularyWord} phrases={KINDS.map((kind) => headOf[kind])}>
        {words.map((each) => (
          <PhraseRow
            key={each.word}
            head={
              <span className="phrase-head phrase-head-word">
                <WordSpelling
                  word={each.word}
                  label={t.vocabularyWordOf(each.word)}
                  disabled={saving}
                  onRename={(typed) => change({ put: { ...each, word: typed }, was: each.word })}
                />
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
            cells={KINDS.map((kind) => (
              <ChipCell
                key={kind}
                chips={each[kind].map((text) => ({ text }))}
                placeholder={t.vocabularyAddReading}
                addLabel={addToLabel[kind](each.word)}
                removeLabel={t.vocabularyRemove}
                disabled={saving}
                split={readingsOf}
                onAdd={(typed) => addTo(each, kind, typed)}
                onRemove={(text) =>
                  void keep(
                    each,
                    kind,
                    each[kind].filter((other) => other !== text),
                  )
                }
              />
            ))}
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
                value={readings}
                placeholder={t.vocabularyReadings}
                aria-label={t.vocabularyReadings}
                disabled={saving}
                onChange={(event) => setReadings(event.currentTarget.value)}
                onKeyDown={onEnter}
              />
            </span>
          </td>
          <td>
            <span className="chip-add chip-add-wide">
              <Input
                value={mistakes}
                placeholder={t.vocabularyMistakes}
                aria-label={t.vocabularyMistakes}
                disabled={saving}
                onChange={(event) => setMistakes(event.currentTarget.value)}
                onKeyDown={onEnter}
              />
              <Button
                type="button"
                className="chip-add-button"
                aria-label={t.vocabularyAdd}
                title={t.vocabularyAdd}
                disabled={saving || word.trim() === '' || tooMuch}
                onClick={() => void add()}
              >
                <Plus size={13} aria-hidden />
              </Button>
            </span>
          </td>
        </tr>
      </PhraseTable>
      {tooMuch || rowTooMuch !== null ? (
        <p className="error" role="status">
          {t.vocabularyTooMuch(MAX_WAYS, MAX_WORD)}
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

function WordSpelling({
  word,
  label,
  disabled,
  onRename,
}: {
  word: string;
  label: string;
  disabled: boolean;
  onRename: (typed: string) => Promise<boolean>;
}) {
  const [text, setText] = useState(word);
  const putBack = useRef(false);
  useEffect(() => setText(word), [word]);
  const done = async () => {
    if (putBack.current) {
      putBack.current = false;
      return setText(word);
    }
    const typed = text.trim();
    if (!typed || typed === word) return setText(word);
    if (!(await onRename(typed))) setText(word);
  };
  return (
    <Input
      className="phrase-word"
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
