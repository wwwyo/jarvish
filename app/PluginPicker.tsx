// The Claude Code plugins Jarvis starts with, picked in the first-run steps and the settings window's Agent
// section: a tile for each plugin Jarvis offers, and the plugins the owner's own Claude Code already has, each off
// until ticked, so they need not be installed again. In the first-run steps the offered ones checked by default
// (memory) start checked, as a draft kept when the owner goes on; the settings window shows only what is kept. Every
// click is kept at once, one at a time (wrapper/plugins.ts), which fetches an offered plugin the first time it is on.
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

/** The view with the offered plugins checked by default turned on: the first-run steps' draft. */
export function withDefaults(view: PluginsView): PluginsView {
  return { ...view, offered: view.offered.map((plugin) => ({ ...plugin, on: plugin.byDefault })) };
}

export function PluginPicker({
  connection,
  t,
  draft = false,
  onPending,
  onSaving,
  locked = false,
}: {
  connection: Connection;
  t: Messages;
  /** The first-run steps: before the owner chose, show the defaults checked and hand them to onPending. */
  draft?: boolean;
  /**
   * Called with the draft still to keep (the defaults, before the owner chose), or null once kept; the first-run
   * steps keep it when the owner goes on.
   */
  onPending?: (picks: PluginsChange | null) => void;
  /** Called with true while a click is being kept, and false once the wrapper answered. */
  onSaving?: (saving: boolean) => void;
  /** True while the first-run steps keep the draft themselves, so no click starts a second save meanwhile. */
  locked?: boolean;
}) {
  const client = useMemo(() => new SetupClient(connection), [connection]);
  const [view, setView] = useState<PluginsView | null | 'failed'>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Whether the view shows a draft not kept yet, so a failed save hands it back to the first-run steps.
  const drafted = useRef(false);

  useEffect(() => {
    client.plugins().then(
      (found) => {
        if (!found) return setView('failed');
        const shown = draft && !found.chosen ? withDefaults(found) : found;
        drafted.current = shown !== found;
        setView(shown);
        onPending?.(drafted.current ? picksOf(shown) : null);
      },
      () => setView('failed'),
    );
  }, [client, draft, onPending]);

  // One save at a time (the boxes are off while one runs), so each starts from what the wrapper last answered.
  const pick = useCallback(
    async (kind: keyof PluginsChange, id: string, on: boolean) => {
      if (!view || view === 'failed' || saving || locked) return;
      const before = view;
      const wasDraft = drafted.current;
      // Shown at once; the wrapper's answer follows.
      setView({
        ...view,
        offered: view.offered.map((plugin) => (kind === 'offered' && plugin.key === id ? { ...plugin, on } : plugin)),
        owned: view.owned.map((plugin) => (kind === 'carried' && plugin.id === id ? { ...plugin, on } : plugin)),
      });
      setSaving(true);
      onSaving?.(true);
      setProblem(null);
      onPending?.(null);
      const answer = await client.setPlugins(toggled(picksOf(before), kind, id, on)).catch(() => ({ status: 0 }));
      setSaving(false);
      onSaving?.(false);
      if ('offered' in answer) {
        drafted.current = false;
        setView(answer);
        if (answer.failed.length > 0) setProblem(t.pluginNotFetched);
      } else {
        // Not kept: back to what was shown before, and the draft is still the first-run steps' to keep.
        setView(before);
        if (wasDraft) onPending?.(picksOf(before));
        setProblem(t.setupNotKept);
      }
    },
    [client, view, saving, locked, onPending, onSaving, t],
  );

  if (view === null) return <p className="settings-empty">{t.loading}</p>;
  if (view === 'failed') return <p className="error">{t.pluginsUnreadable}</p>;
  if (view.harness !== 'claude-code') return <p className="settings-empty">{t.pluginsOnlyClaudeCode}</p>;

  const off = saving || locked;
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
                disabled={off}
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
                    disabled={off}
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
