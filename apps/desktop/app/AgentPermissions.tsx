import { PERMISSION_MODES, type PermissionMode } from '@navie/shared/permission-mode.ts';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/react/radio';
import { useState } from 'react';

import type { Messages } from './i18n/index.ts';
import { type Connection, saveSetting, SetupClient, type SetupView } from './wrapper.ts';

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
      const saved = await saveSetting(connection, 'permission_mode', next);
      if (!saved || !('value' in saved)) {
        setNote(t.setupNotKept);
        return;
      }
      onSetup({ ...setup, permissionMode: saved.value });
      const answer = await new SetupClient(connection).read().catch(() => null);
      if (answer) onSetup(answer);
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
