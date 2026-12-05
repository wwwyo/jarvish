import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { CopyCheck, Plus } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import type { Messages } from './i18n/index.ts';
import { WaveLoading } from './WaveLoading.tsx';
import { type Connection, type PluginsChange, type PluginsView, SetupClient } from './wrapper.ts';

function shownOn(view: PluginsView, plugin: PluginsView['offered'][number]): boolean {
  return plugin.on || (!view.chosen && plugin.byDefault);
}

type Offered = PluginsView['offered'][number];
type Owned = PluginsView['owned'][number];

export function flatList(
  view: PluginsView,
): ({ kind: 'offered'; plugin: Offered; name: string } | { kind: 'owned'; plugin: Owned; name: string })[] {
  return [
    ...view.offered.map((plugin) => ({ kind: 'offered' as const, plugin, name: plugin.plugin })),
    ...view.owned.map((plugin) => ({ kind: 'owned' as const, plugin, name: plugin.name })),
  ].sort((a, b) => a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind));
}

export function picksOf(view: PluginsView): PluginsChange {
  return {
    offered: view.offered.filter((plugin) => shownOn(view, plugin)).map((plugin) => plugin.key),
    carried: view.owned.filter((plugin) => plugin.on).map((plugin) => plugin.id),
  };
}

export function carrying(view: PluginsView, carried: readonly string[]): PluginsChange {
  return { offered: picksOf(view).offered, carried: [...carried] };
}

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
  onAdd?: () => void;
  shown?: number;
  onSaving?: (saving: boolean) => void;
  flat?: boolean;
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

  const keep = useCallback(
    async (carried: string[]) => {
      if (!view || view === 'failed' || saving) return;
      const before = view;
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
