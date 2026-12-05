// The plugins Jarvis's Claude Code starts with, picked in the first-run steps and the settings window's connectors.
// The same row for each (its name, where it comes from and its version, and a switch). In the first-run steps the ones
// Jarvis offers (its memory, on by default) come first, then the ones the owner's own Claude Code already has, to
// carry over: they are off until turned on, so nothing is loaded unasked, and "Carry over all" turns them all on at
// once. The settings window shows every plugin in one flat list by name, not split by where it came from, with no
// carrying over (`flat`); the plugin folders added there join the end of the same list. "Add a plugin" opens where one
// Claude Code does not have is added. Until the owner has chosen, the offered ones checked by default show on, and the
// first click keeps them so. Every click is kept at once, one at a time (wrapper/plugins.ts).
import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { CopyCheck, Plus } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import type { Messages } from './i18n/index.ts';
import { WaveLoading } from './WaveLoading.tsx';
import { type Connection, type PluginsChange, type PluginsView, SetupClient } from './wrapper.ts';

/** Whether an offered plugin shows on: as kept, or checked by default until the owner has chosen. */
function shownOn(view: PluginsView, plugin: PluginsView['offered'][number]): boolean {
  return plugin.on || (!view.chosen && plugin.byDefault);
}

type Offered = PluginsView['offered'][number];
type Owned = PluginsView['owned'][number];

/** Every plugin in one list by name, Jarvis's offered ones and the owner's alike (the settings window's list). */
export function flatList(
  view: PluginsView,
): ({ kind: 'offered'; plugin: Offered; name: string } | { kind: 'owned'; plugin: Owned; name: string })[] {
  return [
    ...view.offered.map((plugin) => ({ kind: 'offered' as const, plugin, name: plugin.plugin })),
    ...view.owned.map((plugin) => ({ kind: 'owned' as const, plugin, name: plugin.name })),
  ].sort((a, b) => a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind));
}

/** The picks the view shows. */
export function picksOf(view: PluginsView): PluginsChange {
  return {
    offered: view.offered.filter((plugin) => shownOn(view, plugin)).map((plugin) => plugin.key),
    carried: view.owned.filter((plugin) => plugin.on).map((plugin) => plugin.id),
  };
}

/** The picks with the owner's plugins carried over as given, the offered ones as they are. */
export function carrying(view: PluginsView, carried: readonly string[]): PluginsChange {
  return { offered: picksOf(view).offered, carried: [...carried] };
}

/**
 * Keeps what the picks show when the owner has not chosen yet (the first-run steps going on without a click), so
 * the plugins checked by default are set up. False when it could not be kept.
 */
export async function keepDefaults(client: SetupClient): Promise<boolean> {
  const view = await client.plugins().catch(() => null);
  if (!view) return false;
  if (view.chosen) return true;
  const answer = await client.setPlugins(picksOf(view)).catch(() => ({ status: 0 }));
  return 'offered' in answer;
}

export function PluginPicker({
  connection,
  t,
  onAdd,
  shown = 0,
  onSaving,
  flat = false,
  children,
}: {
  connection: Connection;
  t: Messages;
  /** Opens where a plugin is added; without it there is no "Add a plugin" button. */
  onAdd?: () => void;
  /** Changes each time the window is shown, so the list is read again. */
  shown?: number;
  /** Told when a save starts and ends, so the first-run steps wait for it before going on. */
  onSaving?: (saving: boolean) => void;
  /** One list of every plugin with no carrying over, as the settings window shows them. */
  flat?: boolean;
  /** More rows (`li`) at the end of the flat list: the plugin folders added in the settings window. */
  children?: ReactNode;
}) {
  const client = useMemo(() => new SetupClient(connection), [connection]);
  const [view, setView] = useState<PluginsView | null | 'failed'>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => onSaving?.(saving), [onSaving, saving]);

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

  /** An offered plugin on or off, kept with the picks. */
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
      const offered = picksOf(before).offered.filter((each) => each !== key);
      const answer = await client
        .setPlugins({ offered: next ? [...offered, key] : offered, carried: picksOf(before).carried })
        .catch(() => ({ status: 0 }));
      const kept = 'offered' in answer;
      // What was kept shows even if the read after it fails, so a later click starts from it.
      if (kept) setView(answer);
      const found = await client.plugins().catch(() => null);
      setSaving(false);
      if (found) setView(found);
      else if (!kept) setView(before);
      if (!kept) setProblem(t.setupNotKept);
      else if (next && found && !found.offered.find((plugin) => plugin.key === key)?.installed) {
        setProblem(t.pluginNotFetched);
      }
    },
    [client, view, saving, t],
  );

  if (view === null) return <WaveLoading label={t.loading} />;
  if (view === 'failed') return <p className="error">{t.pluginsUnreadable}</p>;
  if (view.harness !== 'claude-code') return <p className="settings-empty">{t.pluginsOnlyClaudeCode}</p>;

  const on = view.owned.filter((plugin) => plugin.on).map((plugin) => plugin.id);
  const allOn = view.owned.length > 0 && on.length === view.owned.length;

  const offeredRow = (plugin: Offered) => (
    <li key={`offered:${plugin.key}`} className="grouped-row">
      <Field className="form-toggle">
        <Switch
          checked={shownOn(view, plugin)}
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
  );
  const ownedRow = (plugin: Owned) => (
    <li key={`owned:${plugin.id}`} className="grouped-row">
      <Field className="form-toggle" title={plugin.description}>
        <Switch
          checked={plugin.on}
          disabled={saving}
          onCheckedChange={(next) => void keep(next ? [...on, plugin.id] : on.filter((each) => each !== plugin.id))}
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
  );
  const problemLine = problem ? (
    <p className="error" role="status">
      {problem}
    </p>
  ) : null;
  const addButton = onAdd ? (
    <Button type="button" className="with-icon" onClick={onAdd}>
      <Plus size={14} aria-hidden />
      {t.addPlugin}
    </Button>
  ) : null;

  if (flat) {
    const rows = flatList(view);
    const hasMore = Array.isArray(children) ? children.some(Boolean) : Boolean(children);
    return (
      <div className="plugin-picker">
        {rows.length === 0 && !hasMore ? (
          <p className="settings-empty">{t.none}</p>
        ) : (
          <ul className="grouped">
            {rows.map((row) => (row.kind === 'offered' ? offeredRow(row.plugin) : ownedRow(row.plugin)))}
            {children}
          </ul>
        )}
        {problemLine}
        {addButton ? <div className="plugin-actions">{addButton}</div> : null}
      </div>
    );
  }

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
        {addButton}
      </div>
      {view.offered.length > 0 ? (
        <section className="plugin-carry" aria-labelledby="plugin-offered">
          <h3 id="plugin-offered">{t.pluginsOfferedTitle}</h3>
          <ul className="grouped plugin-owned">{view.offered.map(offeredRow)}</ul>
        </section>
      ) : null}
      <section className="plugin-carry" aria-labelledby="plugin-carry">
        <h3 id="plugin-carry">{t.pluginsCarryTitle}</h3>
        {view.owned.length === 0 ? (
          <p className="settings-empty">{t.pluginsCarryNone}</p>
        ) : (
          <ul className="grouped plugin-owned">{view.owned.map(ownedRow)}</ul>
        )}
      </section>
      {problemLine}
    </div>
  );
}
