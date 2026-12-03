// The plugins Jarvis's Claude Code starts with, picked in the first-run steps and the settings window's connectors.
// First the ones Jarvis offers (its memory, on by default), then the ones the owner's own Claude Code already has,
// carried over: the same row for each (its name, where it comes from and its version, and a switch). The owner's
// are off until turned on, so nothing is loaded unasked; "Carry over all" turns them all on at once, and "Add a
// plugin" opens where one Claude Code does not have is added. The memory plugin's switch is the memory picked in
// MemoryPicker.tsx (on: Jarvis's own, off: Claude Code's own), so the two never disagree. Every click is kept at
// once, one at a time (wrapper/plugins.ts, wrapper/setup.ts).
import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { CopyCheck, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import type { Messages } from './i18n/index.ts';
import { type Connection, type PluginsChange, type PluginsView, SetupClient, type SetupView } from './wrapper.ts';

/** The offered plugin that is Jarvis's memory (wrapper/setup.ts). */
const MEMORY_PLUGIN = 'memory';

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
  onSetup,
  shown = 0,
}: {
  connection: Connection;
  t: Messages;
  /** Told the setup after the memory plugin's switch changed which memory Jarvis keeps. */
  onSetup?: (setup: SetupView) => void;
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

  /**
   * An offered plugin on or off. The memory plugin goes with the memory choice; any other is kept with the picks.
   */
  const switchOffered = useCallback(
    async (key: string, next: boolean) => {
      if (!view || view === 'failed' || saving) return;
      const before = view;
      setView({
        ...view,
        offered: view.offered.map((plugin) => (plugin.key === key ? { ...plugin, on: next } : plugin)),
      });
      setSaving(true);
      setProblem(null);
      let kept = false;
      if (key === MEMORY_PLUGIN) {
        const answer = await client.change({ memory: next ? 'jarvis' : 'claude-code' }).catch(() => ({ status: 0 }));
        if ('memory' in answer) {
          kept = true;
          onSetup?.(answer);
        }
      } else {
        const offered = picksOf(before).offered.filter((each) => each !== key);
        const answer = await client
          .setPlugins({ offered: next ? [...offered, key] : offered, carried: picksOf(before).carried })
          .catch(() => ({ status: 0 }));
        kept = 'offered' in answer;
      }
      const found = await client.plugins().catch(() => null);
      setSaving(false);
      if (found) setView(found);
      else if (!kept) setView(before);
      if (!kept) setProblem(t.setupNotKept);
      else if (next && found && !found.offered.find((plugin) => plugin.key === key)?.installed) {
        setProblem(t.pluginNotFetched);
      }
    },
    [client, view, saving, t, onSetup],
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
      {view.offered.length > 0 ? (
        <section className="plugin-carry" aria-labelledby="plugin-offered">
          <h3 id="plugin-offered">{t.pluginsOfferedTitle}</h3>
          <ul className="grouped plugin-owned">
            {view.offered.map((plugin) => (
              <li key={plugin.key} className="grouped-row">
                <Field className="form-toggle">
                  <Switch
                    checked={plugin.on || (!view.chosen && plugin.byDefault)}
                    disabled={saving}
                    onCheckedChange={(next) => void switchOffered(plugin.key, next)}
                  >
                    <SwitchThumb />
                  </Switch>
                  <FieldLabel>{plugin.plugin}</FieldLabel>
                  <FieldDescription>
                    {plugin.marketplace}
                    {plugin.version ? ` · ${plugin.version}` : ''}
                    {plugin.withoutAsking ? ` · ${t.pluginWithoutAsking}` : ''}
                  </FieldDescription>
                </Field>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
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
