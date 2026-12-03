// The plugins the owner's own Claude Code already has, carried over to Jarvis's Claude Code, picked in the first-run
// steps and the settings window's connectors: a switch for each (off until turned on, so nothing is loaded unasked),
// "Carry over all" to turn them all on at once, and "Add a plugin" for one Claude Code does not have. Jarvis's own
// memory plugin is not shown here: it is the memory picked in MemoryPicker.tsx, and its state is kept as it is.
// Every click is kept at once, one at a time (wrapper/plugins.ts).
import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { CopyCheck, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import type { Messages } from './i18n/index.ts';
import { type Connection, type PluginsChange, type PluginsView, SetupClient } from './wrapper.ts';

/** The picks the view shows, as kept. */
export function picksOf(view: PluginsView): PluginsChange {
  return {
    offered: view.offered.filter((plugin) => plugin.on).map((plugin) => plugin.key),
    carried: view.owned.filter((plugin) => plugin.on).map((plugin) => plugin.id),
  };
}

/** The picks with the owner's plugins carried over as given, the offered ones as they are. */
export function carrying(view: PluginsView, carried: readonly string[]): PluginsChange {
  return { offered: picksOf(view).offered, carried: [...carried] };
}

export function PluginPicker({
  connection,
  t,
  onAdd,
  shown = 0,
}: {
  connection: Connection;
  t: Messages;
  /** Opens where a plugin is added; without it there is no "Add a plugin" button. */
  onAdd?: () => void;
  /** Changes each time the window is shown, so the list is read again. */
  shown?: number;
}) {
  const client = useMemo(() => new SetupClient(connection), [connection]);
  const [view, setView] = useState<PluginsView | null | 'failed'>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    void shown;
    client.plugins().then(
      (found) => setView(found ?? 'failed'),
      () => setView('failed'),
    );
  }, [client, shown]);

  // One save at a time (the switches are off while one runs), so each starts from what the wrapper last answered.
  const keep = useCallback(
    async (carried: string[]) => {
      if (!view || view === 'failed' || saving) return;
      const before = view;
      // Shown at once; the wrapper's answer follows.
      setView({ ...view, owned: view.owned.map((plugin) => ({ ...plugin, on: carried.includes(plugin.id) })) });
      setSaving(true);
      setProblem(null);
      const answer = await client.setPlugins(carrying(before, carried)).catch(() => ({ status: 0 }));
      setSaving(false);
      if ('offered' in answer) {
        setView(answer);
        if (answer.failed.length > 0) setProblem(t.pluginNotFetched);
      } else {
        setView(before);
        setProblem(t.setupNotKept);
      }
    },
    [client, view, saving, t],
  );

  if (view === null) return <p className="settings-empty">{t.loading}</p>;
  if (view === 'failed') return <p className="error">{t.pluginsUnreadable}</p>;
  if (view.harness !== 'claude-code') return <p className="settings-empty">{t.pluginsOnlyClaudeCode}</p>;

  const on = view.owned.filter((plugin) => plugin.on).map((plugin) => plugin.id);
  const allOn = view.owned.length > 0 && on.length === view.owned.length;

  return (
    <div className="plugin-picker">
      <div className="plugin-actions">
        {view.owned.length > 0 ? (
          <Button
            type="button"
            className="with-icon"
            disabled={saving || allOn}
            onClick={() => void keep(view.owned.map((plugin) => plugin.id))}
          >
            <CopyCheck size={14} aria-hidden />
            {t.pluginsCarryAll}
          </Button>
        ) : null}
        {onAdd ? (
          <Button type="button" className="with-icon" onClick={onAdd}>
            <Plus size={14} aria-hidden />
            {t.addPlugin}
          </Button>
        ) : null}
      </div>
      <section className="plugin-carry" aria-labelledby="plugin-carry">
        <h3 id="plugin-carry">{t.pluginsCarryTitle}</h3>
        {view.owned.length === 0 ? (
          <p className="settings-empty">{t.pluginsCarryNone}</p>
        ) : (
          <ul className="grouped plugin-owned">
            {view.owned.map((plugin) => (
              <li key={plugin.id} className="grouped-row">
                <Field className="form-toggle" title={plugin.description}>
                  <Switch
                    checked={plugin.on}
                    disabled={saving}
                    onCheckedChange={(next) =>
                      void keep(next ? [...on, plugin.id] : on.filter((each) => each !== plugin.id))
                    }
                  >
                    <SwitchThumb />
                  </Switch>
                  <FieldLabel>{plugin.name}</FieldLabel>
                  <FieldDescription>
                    {plugin.marketplace}
                    {plugin.version ? ` · ${plugin.version}` : ''}
                  </FieldDescription>
                </Field>
              </li>
            ))}
          </ul>
        )}
      </section>
      {problem ? (
        <p className="error" role="status">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
