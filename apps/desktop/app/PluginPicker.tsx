import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { CopyCheck, Plus } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import type { Messages } from './i18n/index.ts';
import { WaveLoading } from './WaveLoading.tsx';
import { type Connection, type PluginsView, saveSetting, SetupClient } from './wrapper.ts';

type Owned = PluginsView['owned'][number];

export function flatList(view: PluginsView): Owned[] {
  return [...view.owned].sort((a, b) => a.name.localeCompare(b.name));
}

export function picksOf(view: PluginsView): string[] {
  return view.owned.filter((plugin) => plugin.on).map((plugin) => plugin.id);
}

export async function keepDefaults(connection: Connection): Promise<boolean> {
  const view = await new SetupClient(connection).plugins().catch(() => null);
  if (!view) return false;
  if (view.chosen || view.harness !== 'claude-code') return true;
  const saved = await saveSetting(connection, 'carried_plugins', picksOf(view));
  return saved !== null && 'value' in saved;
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
      const saved = await saveSetting(connection, 'carried_plugins', carried);
      if (!saved || !('value' in saved)) {
        setSaving(false);
        setView(before);
        setProblem(t.setupNotKept);
        return;
      }
      const kept = saved.value;
      setView({ ...before, owned: before.owned.map((plugin) => ({ ...plugin, on: kept.includes(plugin.id) })) });
      const answer = await client.plugins().catch(() => null);
      setSaving(false);
      if (answer) setView(answer);
    },
    [client, connection, view, saving, t],
  );

  if (view === null) return <WaveLoading label={t.loading} />;
  if (view === 'failed') return <p className="error">{t.pluginsUnreadable}</p>;
  if (view.harness !== 'claude-code') return <p className="settings-empty">{t.pluginsOnlyClaudeCode}</p>;

  const on = view.owned.filter((plugin) => plugin.on).map((plugin) => plugin.id);
  const allOn = view.owned.length > 0 && on.length === view.owned.length;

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
            {rows.map(ownedRow)}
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
