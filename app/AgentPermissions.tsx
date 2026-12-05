// The settings window's choice of how Jarvis's Claude Code asks before a step (its permission mode): auto, the
// default, lets Claude Code's classifier run what it judges safe and stop the rest; default and acceptEdits ask
// more, and bypassPermissions asks for nothing, which the window says while it is picked. Kept by
// the wrapper (wrapper/setup.ts) and used from the next message on.
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { useState } from 'react';

import { PERMISSION_MODES, type PermissionMode } from '../src/permission-mode.ts';
import type { Messages } from './i18n/index.ts';
import { type Connection, SetupClient, type SetupView } from './wrapper.ts';

export function AgentPermissions({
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
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const words: Record<PermissionMode, string> = {
    auto: t.permissionAuto,
    default: t.permissionDefault,
    acceptEdits: t.permissionAcceptEdits,
    bypassPermissions: t.permissionBypass,
  };

  const pick = async (next: PermissionMode) => {
    if (next === setup.permissionMode) return;
    setNote(null);
    setChanging(true);
    try {
      const answer = await new SetupClient(connection).change({ permissionMode: next }).catch(() => ({ status: 0 }));
      if ('auth' in answer) onSetup(answer);
      else setNote(t.setupNotKept);
    } finally {
      setChanging(false);
    }
  };

  return (
    <>
      <Field className="agent-methods">
        <FieldLabel>{t.permissionMode}</FieldLabel>
        <RadioGroup
          value={setup.permissionMode}
          disabled={changing}
          onValueChange={(next) => {
            const mode = PERMISSION_MODES.find((each) => each === next);
            if (mode) void pick(mode);
          }}
        >
          {PERMISSION_MODES.map((mode) => (
            <label key={mode} className="agent-method">
              <Radio value={mode}>
                <RadioIndicator />
              </Radio>
              <span>
                <strong>{words[mode]}</strong>
                {mode === 'bypassPermissions' && setup.permissionMode === mode ? (
                  <span className="settings-sub settings-warning">{t.permissionBypassWarning}</span>
                ) : null}
              </span>
            </label>
          ))}
        </RadioGroup>
      </Field>
      {note ? (
        <p className="settings-note settings-note-failed" role="status">
          {note}
        </p>
      ) : null}
    </>
  );
}
