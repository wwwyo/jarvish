// Which memory Jarvis keeps, picked in the first-run steps and the settings window's Agent section: Jarvis's own
// memory (the default), or, when the agent is Claude Code, Claude Code's own memory. Each is a row of a vertical list
// with what it does in one line; the picked one has a tick. Kept by the wrapper (wrapper/setup.ts), which turns
// Jarvis's memory plugin on or off with it, from the next message on.
import { Brain, Check, type LucideIcon, SquareTerminal } from 'lucide-react';
import { useState } from 'react';

import type { Messages } from './i18n/index.ts';
import { type Connection, type Memory, SetupClient, type SetupView } from './wrapper.ts';

const MARKS: Record<Memory, LucideIcon> = { jarvis: Brain, 'claude-code': SquareTerminal };

export function MemoryPicker({
  connection,
  setup,
  onSetup,
  t,
}: {
  connection: Connection;
  setup: SetupView;
  onSetup: (setup: SetupView) => void;
  t: Messages;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const words: Record<Memory, { name: string; about: string }> = {
    jarvis: { name: t.memoryJarvis, about: t.memoryJarvisAbout },
    'claude-code': { name: t.memoryClaude, about: t.memoryClaudeAbout },
  };

  const pick = async (memory: Memory) => {
    if (busy || memory === setup.memory) return;
    setBusy(true);
    setFailed(false);
    const answer = await new SetupClient(connection).change({ memory }).catch(() => ({ status: 0 }));
    setBusy(false);
    if ('memory' in answer) onSetup(answer);
    else setFailed(true);
  };

  return (
    <>
      <div className="row-list" role="radiogroup" aria-label={t.memoryTitle} aria-busy={busy}>
        {setup.memories.map((memory) => {
          const Mark = MARKS[memory];
          const picked = memory === setup.memory;
          return (
            <button
              key={memory}
              type="button"
              role="radio"
              aria-checked={picked}
              className="list-row"
              data-picked={picked ? '' : undefined}
              disabled={busy}
              onClick={() => void pick(memory)}
            >
              <span className="list-row-mark" aria-hidden>
                <Mark size={18} />
              </span>
              <span className="list-row-text">
                <strong>
                  {words[memory].name}
                  {memory === 'jarvis' ? <small className="list-row-tag">{t.memoryDefault}</small> : null}
                </strong>
                <small>{words[memory].about}</small>
              </span>
              <span className="list-row-check" aria-hidden>
                {picked ? <Check size={16} strokeWidth={2.5} /> : null}
              </span>
            </button>
          );
        })}
      </div>
      {failed ? (
        <p className="error" role="status">
          {t.setupNotKept}
        </p>
      ) : null}
    </>
  );
}
