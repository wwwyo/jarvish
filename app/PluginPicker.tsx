// The Claude Code plugins Jarvis starts with, picked in the first-run steps and the settings window's Agent
// section: a tile for each plugin Jarvis offers (memory, checked until the owner unticks it), and the plugins the
// owner's own Claude Code already has, each off until ticked, so they need not be installed again. Every click is
// kept at once (wrapper/plugins.ts), which fetches an offered plugin the first time it is on.
import { Blocks, Brain, Check, Loader, type LucideIcon, SquareTerminal } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Messages } from './i18n/index.ts';
import { type Connection, type PluginsChange, type PluginsView, SetupClient } from './wrapper.ts';

/** The picks the view shows: what is kept, or what is checked by default before the owner chose. */
export function picksOf(view: PluginsView): PluginsChange {
  return {
    offered: view.offered.filter((plugin) => plugin.on).map((plugin) => plugin.key),
    carried: view.owned.filter((plugin) => plugin.on).map((plugin) => plugin.id),
  };
}

/** The picks with one plugin turned on or off. */
export function toggled(picks: PluginsChange, kind: keyof PluginsChange, id: string, on: boolean): PluginsChange {
  const rest = picks[kind].filter((each) => each !== id);
  return { ...picks, [kind]: on ? [...rest, id] : rest };
}

export function PluginPicker({
  connection,
  t,
  onPending,
}: {
  connection: Connection;
  t: Messages;
  /**
   * Called with the picks still to keep when the owner has not chosen yet (the defaults), or null once kept; the
   * first-run steps keep them when the owner goes on.
   */
  onPending?: (picks: PluginsChange | null) => void;
}) {
  const client = useMemo(() => new SetupClient(connection), [connection]);
  const [view, setView] = useState<PluginsView | null | 'failed'>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Counts the clicks, so an answer to an earlier one never shows over a later one.
  const clicks = useRef(0);

  useEffect(() => {
    client.plugins().then(
      (found) => {
        setView(found ?? 'failed');
        if (found) onPending?.(found.chosen ? null : picksOf(found));
      },
      () => setView('failed'),
    );
  }, [client, onPending]);

  const pick = useCallback(
    async (kind: keyof PluginsChange, id: string, on: boolean) => {
      if (!view || view === 'failed') return;
      const picks = toggled(picksOf(view), kind, id, on);
      const click = ++clicks.current;
      // Shown at once; the wrapper's answer follows.
      setView({
        ...view,
        offered: view.offered.map((plugin) => (kind === 'offered' && plugin.key === id ? { ...plugin, on } : plugin)),
        owned: view.owned.map((plugin) => (kind === 'carried' && plugin.id === id ? { ...plugin, on } : plugin)),
      });
      setSaving(true);
      setProblem(null);
      onPending?.(null);
      const answer = await client.setPlugins(picks).catch(() => ({ status: 0 }));
      if (click !== clicks.current) return;
      setSaving(false);
      if ('offered' in answer) {
        setView(answer);
        if (answer.failed.length > 0) setProblem(t.pluginNotFetched);
      } else {
        setProblem(t.setupNotKept);
      }
    },
    [client, view, onPending, t],
  );

  if (view === null) return <p className="settings-empty">{t.loading}</p>;
  if (view === 'failed') return <p className="error">{t.pluginsUnreadable}</p>;
  if (view.harness !== 'claude-code') return <p className="settings-empty">{t.pluginsOnlyClaudeCode}</p>;

  const marks: Record<string, { icon: LucideIcon; label: string }> = {
    memory: { icon: Brain, label: t.pluginMemory },
  };

  return (
    <div className="plugin-picker">
      <fieldset className="plugin-tiles">
        <legend className="visually-hidden">{t.onboardingPluginsTitle}</legend>
        {view.offered.map((plugin) => {
          const mark = marks[plugin.key] ?? { icon: Blocks, label: plugin.plugin };
          const fetching = saving && plugin.on && !plugin.installed;
          return (
            <label key={plugin.key} className="plugin-tile" title={plugin.plugin}>
              <input
                type="checkbox"
                checked={plugin.on}
                onChange={(event) => void pick('offered', plugin.key, event.currentTarget.checked)}
              />
              <span className="plugin-mark" aria-hidden>
                <mark.icon size={24} />
              </span>
              <strong>{mark.label}</strong>
              <span className="language-picked plugin-picked" aria-hidden>
                {fetching ? <Loader size={13} className="spin" /> : <Check size={13} strokeWidth={3} />}
              </span>
              {fetching ? <span className="visually-hidden">{t.pluginFetching}</span> : null}
            </label>
          );
        })}
      </fieldset>
      <section className="plugin-carry" aria-labelledby="plugin-carry">
        <h3 id="plugin-carry" className="with-icon">
          <SquareTerminal size={14} aria-hidden />
          {t.pluginsCarryTitle}
        </h3>
        {view.owned.length === 0 ? (
          <p className="settings-empty">{t.pluginsCarryNone}</p>
        ) : (
          <ul className="settings-list plugin-owned">
            {view.owned.map((plugin) => (
              <li key={plugin.id}>
                <label className="switch plugin-row" title={plugin.description}>
                  <input
                    type="checkbox"
                    checked={plugin.on}
                    onChange={(event) => void pick('carried', plugin.id, event.currentTarget.checked)}
                  />
                  <span>
                    <strong>{plugin.name}</strong>
                    <small>
                      {plugin.marketplace}
                      {plugin.version ? ` · ${plugin.version}` : ''}
                    </small>
                  </span>
                </label>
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
