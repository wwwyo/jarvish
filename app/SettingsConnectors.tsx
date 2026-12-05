// The settings window's Connectors section: what the owner adds to Jarvis, in one place with a tab for each kind,
// as macOS's own settings list them. Plugins come first: every plugin in one flat list, not split by where it came
// from (Jarvis's own, the owner's Claude Code's, or a plugin folder added here; PluginPicker.tsx). Carrying over the
// owner's Claude Code plugins is offered only in the first-run steps. Then MCP servers: the ones the owner added and
// the ones plugins bring, each row opening the server's own page with its tools (each set to ask every time or always
// allow) and, for an added one, its resources (each switched to be loaded at every start, wrapper/always.ts). Then
// skills. These are Jarvis's own, not Claude Code's MCP servers or claude.ai's connectors. Everything kept here can be
// added, listed, changed and removed: an added server on the form it was added with, a plugin folder by its path, a
// skill by its description and instructions, and the variables for the servers (a key, kept in the macOS Keychain
// and written into a server as ${NAME}) under the MCP tab or right from a server's form, by typing a new value, since
// a value is never shown again. The owner's own clicks here are the yes, so nothing is asked on the card; removing a
// server, a plugin folder or a skill takes a second press. Few words: no notes on when a change holds or how it works,
// and only a change that failed says so.
import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { PasswordInput, PasswordInputControl, PasswordInputToggle } from '@ui-sdk/react/password-input';
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from '@ui-sdk/react/segmented-control';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs';
import { Textarea } from '@ui-sdk/react/textarea';
import { ChevronLeft, ChevronRight, Eye, EyeOff, Plus, Puzzle, Server, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react';

import type { AlwaysItem } from '../wrapper/always.ts';
import type { AddedServer, PluginServerView, SettingsView } from '../wrapper/events.ts';
import type { Skill } from '../wrapper/extensions.ts';
import { LabeledField, SelectField } from './form-parts.tsx';
import { type Messages, useMessages } from './i18n/index.ts';
import { PluginPicker } from './PluginPicker.tsx';
import {
  ALL_TOOLS,
  askingOf,
  EMPTY_FORM,
  formOf,
  type FormProblem,
  type HeaderRow,
  namedOnly,
  type ServerForm,
  type ServerInput,
  serverInput,
  VARIABLE_NAME,
  type VariableRow,
  whereOf,
} from './settings-form.ts';
import { WaveLoading } from './WaveLoading.tsx';
import {
  type Connection,
  readAlways,
  saveAlways,
  type ServerInside,
  type ServerSource,
  type SettingsChange,
  type SettingsClient,
} from './wrapper.ts';

const TABS = ['plugins', 'mcp', 'skills'] as const;
type Tab = (typeof TABS)[number];

/** Where the section is: a tab's list, or a page inside it (a thing's own page, or a form to add or change one). */
type Page =
  | { kind: 'list' }
  | { kind: 'server'; name: string; source: ServerSource }
  | { kind: 'add-server' }
  | { kind: 'edit-server'; name: string }
  | { kind: 'add-plugin' }
  | { kind: 'plugin'; path: string }
  | { kind: 'add-skill' }
  | { kind: 'skill'; name: string }
  | { kind: 'add-variable' }
  | { kind: 'variable'; name: string };

/** A plugin folder's own name, the last part of its path. */
export function folderName(path: string): string {
  return (
    path
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || path
  );
}

/** Why a change failed, in the owner's language when the wrapper gave no words; null when it was made. */
function failureOf(answer: SettingsChange, t: Messages): string | null {
  if ('message' in answer) return null;
  return 'error' in answer ? answer.error : t.changeFailed(answer.status);
}

export function ConnectorsSection({
  connection,
  client,
  shown,
  asked,
}: {
  connection: Connection;
  client: SettingsClient;
  shown: number;
  /** The tab another window asked for (`mcp#2`), if any. */
  asked: string | null;
}) {
  const t = useMessages();
  const [tab, setTab] = useState<Tab>('plugins');
  const [page, setPage] = useState<Page>({ kind: 'list' });
  const [settings, setSettings] = useState<SettingsView | null>(null);
  /** Why the last change failed or the settings could not be read; a change that was made says nothing. */
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    const wanted = asked?.split('#')[0];
    const found = TABS.find((each) => each === wanted);
    if (!found) return;
    setTab(found);
    setPage({ kind: 'list' });
  }, [asked]);

  const load = useCallback(async () => {
    try {
      setSettings(await client.read());
    } catch (error) {
      console.warn('[jarvis] settings:', error);
      setNote(t.settingsUnreadable);
    }
  }, [client, t]);

  // Read again each time the window is shown, since Jarvis may have changed something in the talk.
  useEffect(() => {
    void shown;
    void load();
  }, [load, shown]);

  const change = useCallback(
    async (made: Promise<SettingsChange>) => {
      try {
        const failure = failureOf(await made, t);
        setNote(failure);
        if (failure === null) await load();
        return failure === null;
      } catch (error) {
        console.warn('[jarvis] settings:', error);
        setNote(t.failed);
        return false;
      }
    },
    [load, t],
  );

  const server =
    (page.kind === 'server' && page.source === 'added') || page.kind === 'edit-server'
      ? settings?.mcpServers.find((each) => each.name === page.name)
      : undefined;
  const pluginServer =
    page.kind === 'server' && page.source === 'plugin'
      ? settings?.pluginServers?.find((each) => each.name === page.name)
      : undefined;
  const list = () => {
    setPage({ kind: 'list' });
    setNote(null);
  };
  const kept = (settings?.variables ?? []).map((variable) => variable.name);
  /** The variables' values typed on a server's form are kept first, then the server. */
  const saveServer = async (input: ServerInput, save: (server: AddedServer) => Promise<SettingsChange>) => {
    for (const [name, value] of Object.entries(input.variables ?? {})) {
      if (!(await change(client.setVariable(name, value)))) return false;
    }
    return change(save(input.server));
  };

  return (
    <>
      <Tabs
        className="connector-tabs"
        value={tab}
        onValueChange={(next) => {
          const found = TABS.find((each) => each === next);
          if (!found) return;
          setTab(found);
          list();
        }}
      >
        <TabsList aria-label={t.connectorsKinds}>
          <TabsTab value="plugins">{t.tabPlugins}</TabsTab>
          <TabsTab value="mcp">{t.tabMcp}</TabsTab>
          <TabsTab value="skills">{t.tabSkills}</TabsTab>
        </TabsList>
        {note ? (
          <p className="settings-note settings-note-failed" role="status">
            {note}
          </p>
        ) : null}
        <TabsPanel value="plugins" className="connector-panel">
          {page.kind === 'add-plugin' ? (
            <SubPage back={t.tabPlugins} onBack={list} title={t.addPlugin}>
              <PluginFolderForm
                submit={t.add}
                onSave={async (path) => {
                  const added = await change(client.addPlugin(path));
                  if (added) setPage({ kind: 'list' });
                  return added;
                }}
              />
            </SubPage>
          ) : page.kind === 'plugin' ? (
            <SubPage back={t.tabPlugins} onBack={list} title={folderName(page.path)}>
              <PluginFolderForm
                key={page.path}
                from={page.path}
                submit={t.save}
                onSave={async (path) => {
                  const moved = await change(client.movePlugin(page.path, path));
                  if (moved) setPage({ kind: 'plugin', path });
                  return moved;
                }}
              />
              <div className="sub-page-foot">
                <Twice
                  label={t.remove}
                  again={t.removeAgain}
                  onPress={async () => {
                    if (await change(client.removePlugin(page.path))) list();
                  }}
                />
              </div>
            </SubPage>
          ) : (
            <>
              <PluginPicker
                connection={connection}
                t={t}
                shown={shown}
                flat
                onAdd={() => {
                  setNote(null);
                  setPage({ kind: 'add-plugin' });
                }}
              >
                {(settings?.plugins ?? []).map((path) => (
                  <li key={`folder:${path}`}>
                    <button
                      type="button"
                      className="grouped-row grouped-link"
                      title={path}
                      aria-label={t.pluginOpen(folderName(path))}
                      onClick={() => {
                        setNote(null);
                        setPage({ kind: 'plugin', path });
                      }}
                    >
                      <span className="grouped-text">
                        <strong>{folderName(path)}</strong>
                        <small className="one-line">{path}</small>
                      </span>
                      <ChevronRight size={15} className="grouped-chevron" aria-hidden />
                    </button>
                  </li>
                ))}
              </PluginPicker>
            </>
          )}
        </TabsPanel>
        <TabsPanel value="mcp" className="connector-panel">
          {!settings ? (
            <WaveLoading label={t.loading} />
          ) : page.kind === 'server' && server ? (
            <SubPage back={t.serverBack} onBack={list} title={server.name}>
              <ServerPage
                key={`${server.name} ${whereOf(server)}`}
                server={server}
                connection={connection}
                client={client}
                change={change}
                onRemoved={list}
                onEdit={() => {
                  setNote(null);
                  setPage({ kind: 'edit-server', name: server.name });
                }}
              />
            </SubPage>
          ) : page.kind === 'edit-server' && server ? (
            <SubPage
              back={server.name}
              onBack={() => {
                setNote(null);
                setPage({ kind: 'server', name: server.name, source: 'added' });
              }}
              title={t.serverEdit(server.name)}
            >
              <ServerFormPage
                key={server.name}
                initial={formOf(server)}
                fixedName
                kept={kept}
                submit={t.save}
                onSubmit={async (input) => {
                  const done = await saveServer(input, (changed) => client.editServer(server.name, changed));
                  if (done) setPage({ kind: 'server', name: server.name, source: 'added' });
                  return done;
                }}
              />
            </SubPage>
          ) : page.kind === 'server' && pluginServer ? (
            <SubPage back={t.serverBack} onBack={list} title={pluginServer.plugin}>
              <ServerPage
                key={pluginServer.name}
                plugin={pluginServer}
                connection={connection}
                client={client}
                change={change}
                onRemoved={list}
              />
            </SubPage>
          ) : page.kind === 'add-variable' ? (
            <SubPage back={t.serverBack} onBack={list} title={t.addVariable}>
              <VariableForm
                submit={t.add}
                onSave={async (name, value) => {
                  const done = await change(client.setVariable(name, value));
                  if (done) list();
                  return done;
                }}
              />
            </SubPage>
          ) : page.kind === 'variable' ? (
            <SubPage back={t.serverBack} onBack={list} title={page.name}>
              <VariableForm
                key={page.name}
                name={page.name}
                submit={t.save}
                onSave={(name, value) => change(client.setVariable(name, value))}
              />
              <div className="sub-page-foot">
                <Twice
                  label={t.remove}
                  again={t.removeAgain}
                  onPress={async () => {
                    if (await change(client.removeVariable(page.name))) list();
                  }}
                />
              </div>
            </SubPage>
          ) : page.kind === 'add-server' ? (
            <SubPage back={t.serverBack} onBack={list} title={t.addServer}>
              <ServerFormPage
                initial={EMPTY_FORM}
                kept={kept}
                submit={t.add}
                onSubmit={async (input) => {
                  const done = await saveServer(input, (server) => client.addServer(server));
                  if (done) setPage({ kind: 'server', name: input.server.name, source: 'added' });
                  return done;
                }}
              />
            </SubPage>
          ) : (
            <>
              {settings.mcpServers.length === 0 && (settings.pluginServers ?? []).length === 0 ? (
                <p className="settings-empty">{t.none}</p>
              ) : (
                <ul className="grouped">
                  {(settings.pluginServers ?? []).map((each) => (
                    <li key={each.name}>
                      <button
                        type="button"
                        className="grouped-row grouped-link"
                        aria-label={t.serverOpen(each.plugin)}
                        onClick={() => {
                          setNote(null);
                          setPage({ kind: 'server', name: each.name, source: 'plugin' });
                        }}
                      >
                        <span className="grouped-mark" aria-hidden>
                          <Puzzle size={15} />
                        </span>
                        <span className="grouped-text">
                          <strong>{each.plugin}</strong>
                          <small>{askingOf(each, t)}</small>
                        </span>
                        <ChevronRight size={15} className="grouped-chevron" aria-hidden />
                      </button>
                    </li>
                  ))}
                  {settings.mcpServers.map((each) => (
                    <li key={each.name}>
                      <button
                        type="button"
                        className="grouped-row grouped-link"
                        aria-label={t.serverOpen(each.name)}
                        onClick={() => {
                          setNote(null);
                          setPage({ kind: 'server', name: each.name, source: 'added' });
                        }}
                      >
                        <span className="grouped-mark" aria-hidden>
                          <Server size={15} />
                        </span>
                        <span className="grouped-text">
                          <strong>{each.name}</strong>
                          <small>{askingOf(each, t)}</small>
                        </span>
                        <ChevronRight size={15} className="grouped-chevron" aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="plugin-actions">
                <Button
                  type="button"
                  className="with-icon"
                  onClick={() => {
                    setNote(null);
                    setPage({ kind: 'add-server' });
                  }}
                >
                  <Plus size={14} aria-hidden />
                  {t.addServer}
                </Button>
              </div>
              <section className="settings-group" aria-labelledby="mcp-variables">
                <h3 id="mcp-variables">{t.variables}</h3>
                {kept.length === 0 ? (
                  <p className="settings-empty">{t.none}</p>
                ) : (
                  <ul className="grouped">
                    {kept.map((name) => (
                      <li key={name}>
                        <button
                          type="button"
                          className="grouped-row grouped-link"
                          aria-label={t.variableOpen(name)}
                          onClick={() => {
                            setNote(null);
                            setPage({ kind: 'variable', name });
                          }}
                        >
                          <span className="grouped-text">
                            <strong className="variable-name">{name}</strong>
                          </span>
                          <ChevronRight size={15} className="grouped-chevron" aria-hidden />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="plugin-actions">
                  <Button
                    type="button"
                    className="with-icon"
                    onClick={() => {
                      setNote(null);
                      setPage({ kind: 'add-variable' });
                    }}
                  >
                    <Plus size={14} aria-hidden />
                    {t.addVariable}
                  </Button>
                </div>
              </section>
            </>
          )}
        </TabsPanel>
        <TabsPanel value="skills" className="connector-panel">
          {!settings ? (
            <WaveLoading label={t.loading} />
          ) : page.kind === 'add-skill' ? (
            <SubPage back={t.tabSkills} onBack={list} title={t.addSkill}>
              <SkillForm
                initial={{ name: '', description: '', body: '' }}
                submit={t.add}
                onSave={async (skill) => {
                  const done = await change(client.addSkill(skill));
                  if (done) setPage({ kind: 'skill', name: skill.name });
                  return done;
                }}
              />
            </SubPage>
          ) : page.kind === 'skill' ? (
            <SubPage back={t.tabSkills} onBack={list} title={page.name}>
              <SkillPage key={page.name} name={page.name} client={client} change={change} onRemoved={list} />
            </SubPage>
          ) : (
            <>
              {settings.skills.length === 0 ? (
                <p className="settings-empty">{t.none}</p>
              ) : (
                <ul className="grouped">
                  {settings.skills.map((skill) => (
                    <li key={skill.name}>
                      <button
                        type="button"
                        className="grouped-row grouped-link"
                        aria-label={t.skillOpen(skill.name)}
                        onClick={() => {
                          setNote(null);
                          setPage({ kind: 'skill', name: skill.name });
                        }}
                      >
                        <span className="grouped-text">
                          <strong>{skill.name}</strong>
                          <small className="one-line" title={skill.description}>
                            {skill.description}
                          </small>
                        </span>
                        <ChevronRight size={15} className="grouped-chevron" aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="plugin-actions">
                <Button
                  type="button"
                  className="with-icon"
                  onClick={() => {
                    setNote(null);
                    setPage({ kind: 'add-skill' });
                  }}
                >
                  <Plus size={14} aria-hidden />
                  {t.addSkill}
                </Button>
              </div>
            </>
          )}
        </TabsPanel>
      </Tabs>
    </>
  );
}

/** A page inside a tab, its title beside the way back to the tab's list, as in macOS's settings. */
function SubPage({
  back,
  onBack,
  title,
  children,
}: {
  back: string;
  onBack: () => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="sub-page">
      <div className="sub-page-head">
        <button type="button" className="link sub-page-back" aria-label={back} title={back} onClick={onBack}>
          <ChevronLeft size={17} aria-hidden />
        </button>
        <h3 className="sub-page-title">{title}</h3>
      </div>
      {children}
    </div>
  );
}

/** What a server offers, read when its page opens. */
type Inside = 'reading' | ServerInside | { unreachable: string };

/**
 * An MCP server's own page: how Jarvis reaches it, its tools and their permissions, its resources, removing it.
 * A plugin's server shows only its tools: it comes and goes with its plugin.
 */
function ServerPage({
  server,
  plugin,
  connection,
  client,
  change,
  onRemoved,
  onEdit,
}: {
  server?: AddedServer;
  plugin?: PluginServerView;
  connection: Connection;
  client: SettingsClient;
  change: (made: Promise<SettingsChange>) => Promise<boolean>;
  onRemoved: () => void;
  onEdit?: () => void;
}) {
  const t = useMessages();
  const [inside, setInside] = useState<Inside>('reading');
  const [always, setAlways] = useState<AlwaysItem[] | null>(null);
  const [alwaysFailed, setAlwaysFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = server?.name ?? plugin?.name ?? '';
  const source: ServerSource = server ? 'added' : 'plugin';
  const allowed = server?.allowed ?? plugin?.allowed ?? [];
  const all = allowed.includes(ALL_TOOLS);
  const headers = [...Object.keys(server?.headers ?? {}), ...(server?.secretHeaders ?? [])];

  useEffect(() => {
    let stopped = false;
    client.inside(name, source).then(
      (answer) => {
        if (stopped) return;
        if ('tools' in answer) setInside(answer);
        else if ('unreachable' in answer) setInside(answer);
        else setInside({ unreachable: 'error' in answer ? answer.error : `HTTP ${answer.status}` });
      },
      (error: unknown) => {
        if (!stopped) setInside({ unreachable: error instanceof Error ? error.message : String(error) });
      },
    );
    // What Jarvis always loads reaches only the servers the owner added.
    if (source === 'added') {
      readAlways(connection).then(
        (found) => {
          if (!stopped) setAlways(found.items);
        },
        () => {
          if (!stopped) setAlways([]);
        },
      );
    }
    return () => {
      stopped = true;
    };
  }, [client, connection, name, source]);

  /**
   * One change at a time, so each starts from what the wrapper last answered. A server kept as "every tool" (set
   * before the settings window lost that switch, by Jarvis on the owner's word, or a plugin that runs quietly) has
   * every tool shown as always allowed; setting one to ask turns that into the tools listed now, one by one, minus
   * that one. It drops `*` first, so for a moment more asks, never less.
   */
  const switchTool = async (tool: string, on: boolean) => {
    if (busy) return;
    setBusy(true);
    if (all && !on && tool !== ALL_TOOLS) {
      const others = listed.filter((each) => each !== tool);
      if (await change(client.askAgain(name, ALL_TOOLS, source))) {
        for (const each of others) {
          if (!(await change(client.allowTool(name, each, source)))) break;
        }
      }
    } else {
      await change(on ? client.allowTool(name, tool, source) : client.askAgain(name, tool, source));
    }
    setBusy(false);
  };

  const switchResource = async (uri: string, on: boolean) => {
    if (busy || !always) return;
    const rest = always.filter((item) => !(item.server === name && item.uri === uri));
    const next = on ? [...rest, { server: name, uri }] : rest;
    setBusy(true);
    setAlwaysFailed(null);
    const answer = await saveAlways(connection, next).catch(() => ({ status: 0 }));
    setBusy(false);
    if ('items' in answer) setAlways(answer.items);
    else setAlwaysFailed('error' in answer ? answer.error : t.changeFailed(answer.status));
  };

  // The tools to list: what the server offers, or, when it cannot be reached, the ones that run without asking now.
  const tools =
    inside !== 'reading' && 'tools' in inside
      ? inside.tools
      : allowed
          .filter((name) => name !== ALL_TOOLS)
          .map((name) => ({ name, title: undefined, description: undefined }));
  const listed = tools.map((tool) => tool.name);
  // The resources to list: what the server offers, and the ones loaded at every start that it no longer lists or
  // cannot be reached to list, so each can still be switched off.
  const offered = inside !== 'reading' && 'resources' in inside ? inside.resources : [];
  const loadedElse = (always ?? [])
    .filter((item) => item.server === name && !offered.some((resource) => resource.uri === item.uri))
    .map((item) => ({ uri: item.uri, name: item.uri, description: undefined }));
  const resources = [...offered, ...loadedElse];

  return (
    <>
      {server ? (
        <section className="settings-group" aria-labelledby="server-connection">
          <h3 id="server-connection">{t.serverConnection}</h3>
          <div className="grouped">
            <div className="grouped-row grouped-stack">
              <span className="settings-sub">{server.type}</span>
              <code className="settings-where">{whereOf(server)}</code>
              {headers.length > 0 ? <span className="settings-sub">{t.headers(headers.join(', '))}</span> : null}
              {server.env && server.env.length > 0 ? (
                <span className="settings-sub">{t.passedVariables(server.env.join(', '))}</span>
              ) : null}
            </div>
          </div>
        </section>
      ) : null}
      <section className="settings-group" aria-labelledby="server-tools" aria-busy={inside === 'reading'}>
        <h3 id="server-tools">{t.serverTools}</h3>
        <ul className="grouped">
          {tools.map((tool) => (
            <li key={tool.name} className="grouped-row">
              <ToolLevelRow
                label={tool.title ?? tool.name}
                description={tool.description}
                aria={t.serverToolLevel(tool.name)}
                always={all || allowed.includes(tool.name)}
                disabled={busy}
                onChange={(always) => void switchTool(tool.name, always)}
              />
            </li>
          ))}
          {/* Every tool runs without asking but none can be listed: one row to have them ask again. */}
          {all && tools.length === 0 && inside !== 'reading' ? (
            <li className="grouped-row">
              <ToolLevelRow
                label={t.allTools}
                aria={t.serverToolLevel(t.allTools)}
                always
                disabled={busy}
                onChange={(always) => void switchTool(ALL_TOOLS, always)}
              />
            </li>
          ) : null}
        </ul>
        {inside === 'reading' ? <WaveLoading label={t.serverReading} /> : null}
        {inside !== 'reading' && 'unreachable' in inside ? (
          <p className="settings-note settings-note-failed">{t.serverUnreachable(inside.unreachable)}</p>
        ) : null}
        {inside !== 'reading' && 'tools' in inside && inside.tools.length === 0 ? (
          <p className="settings-empty">{t.serverNoTools}</p>
        ) : null}
      </section>
      {source === 'added' && inside !== 'reading' && ('resources' in inside || loadedElse.length > 0) ? (
        <section className="settings-group" aria-labelledby="server-resources">
          <h3 id="server-resources">{t.serverResources}</h3>
          {resources.length === 0 ? (
            <p className="settings-empty">{t.serverNoResources}</p>
          ) : (
            <ul className="grouped">
              {resources.map((resource) => (
                <li key={resource.uri} className="grouped-row">
                  <ToggleRow
                    label={resource.name}
                    description={resource.description ?? resource.uri}
                    aria={t.serverAlwaysLoad(resource.name)}
                    checked={always?.some((item) => item.server === name && item.uri === resource.uri) ?? false}
                    disabled={busy || always === null}
                    onChange={(on) => void switchResource(resource.uri, on)}
                  />
                </li>
              ))}
            </ul>
          )}
          {alwaysFailed ? <p className="settings-note settings-note-failed">{alwaysFailed}</p> : null}
        </section>
      ) : null}
      {server ? (
        <div className="sub-page-foot">
          {onEdit ? (
            <Button type="button" data-variant="secondary" onClick={onEdit}>
              {t.edit}
            </Button>
          ) : null}
          <Twice
            label={t.serverRemove}
            again={t.removeAgain}
            onPress={async () => {
              if (await change(client.removeServer(server.name))) onRemoved();
            }}
          />
        </div>
      ) : null}
    </>
  );
}

/** A tool's row: its name on the left, and on the right whether it asks every time or is always allowed. */
function ToolLevelRow({
  label,
  description,
  aria,
  always,
  disabled,
  onChange,
}: {
  label: string;
  description?: string;
  aria: string;
  always: boolean;
  disabled: boolean;
  onChange: (always: boolean) => void;
}) {
  const t = useMessages();
  return (
    <div className="tool-level">
      <span className="grouped-text">
        <strong>{label}</strong>
        {description ? <small>{description}</small> : null}
      </span>
      <SegmentedControl
        className="tool-level-control"
        aria-label={aria}
        value={always ? 'always' : 'ask'}
        disabled={disabled}
        onValueChange={(value) => {
          if (value === 'always' || value === 'ask') onChange(value === 'always');
        }}
      >
        <SegmentedControlIndicator />
        <SegmentedControlItem value="ask">{t.toolAsk}</SegmentedControlItem>
        <SegmentedControlItem value="always">{t.toolAlways}</SegmentedControlItem>
      </SegmentedControl>
    </div>
  );
}

/** A row of a grouped list with a switch on the right, as in macOS's settings. */
function ToggleRow({
  label,
  description,
  aria,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description?: string;
  aria?: string;
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Field className="form-toggle">
      <Switch checked={checked} disabled={disabled} aria-label={aria} onCheckedChange={onChange}>
        <SwitchThumb />
      </Switch>
      <FieldLabel>{label}</FieldLabel>
      {description ? <FieldDescription>{description}</FieldDescription> : null}
    </Field>
  );
}

/**
 * The form a server is added with, and changed with: then filled with the server as it is, its name kept, and each
 * header kept in the Keychain shown by its name with an empty value, which keeps the value as it is.
 */
function ServerFormPage({
  initial,
  fixedName = false,
  kept,
  submit: label,
  onSubmit,
}: {
  initial: ServerForm;
  fixedName?: boolean;
  /** The variables Jarvis keeps, by name. */
  kept: readonly string[];
  submit: string;
  onSubmit: (input: ServerInput) => Promise<boolean>;
}) {
  const t = useMessages();
  const [form, setForm] = useState<ServerForm>(initial);
  const [problem, setProblem] = useState<FormProblem | null>(null);
  const set = (key: Exclude<keyof ServerForm, 'headers' | 'values' | 'added'>) => (value: string) =>
    setForm((now) => ({ ...now, [key]: value }));
  const setHeaders = (headers: (now: HeaderRow[]) => HeaderRow[]) =>
    setForm((now) => ({ ...now, headers: headers(now.headers) }));
  const stdio = form.type === 'stdio';
  const named = namedOnly(form);
  const setAdded = (added: (now: VariableRow[]) => VariableRow[]) =>
    setForm((now) => ({ ...now, added: added(now.added) }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const read = serverInput(form);
    if ('problem' in read) return setProblem(read.problem);
    setProblem(null);
    if ((await onSubmit(read)) && !fixedName) setForm(initial);
  };

  return (
    <form className="settings-form grouped-form" onSubmit={submit}>
      <LabeledField label={t.name}>
        <Input value={form.name} onValueChange={set('name')} placeholder="example" disabled={fixedName} />
      </LabeledField>
      <SelectField
        label={t.transport}
        value={form.type}
        choices={[
          { value: 'http', label: 'http' },
          { value: 'sse', label: 'sse' },
          { value: 'stdio', label: t.stdioOnMac },
        ]}
        onPick={set('type')}
      />
      {stdio ? (
        <>
          <LabeledField label={t.command}>
            <Input value={form.command} onValueChange={set('command')} placeholder="npx" />
          </LabeledField>
          <LabeledField label={t.args}>
            <Textarea value={form.args} onValueChange={set('args')} rows={3} />
          </LabeledField>
          <LabeledField label={t.envNames}>
            <Input value={form.env} onValueChange={set('env')} placeholder="SERVICE_API_KEY" />
          </LabeledField>
        </>
      ) : (
        <>
          <LabeledField label={t.url}>
            <Input value={form.url} onValueChange={set('url')} placeholder="https://mcp.example.com/mcp" />
          </LabeledField>
          <HeaderRows rows={form.headers} onChange={setHeaders} />
        </>
      )}
      <FieldSet className="form-field variable-rows">
        <FieldLegend>{t.variables}</FieldLegend>
        {named.map((name) => (
          <div className="variable-row" key={name}>
            <span className="variable-name one-line">{name}</span>
            <ValueInput
              value={form.values[name] ?? ''}
              onChange={(value) => setForm((now) => ({ ...now, values: { ...now.values, [name]: value } }))}
              placeholder={kept.includes(name) ? t.keptValue : t.variableValue}
              label={t.variableValueOf(name)}
            />
          </div>
        ))}
        <AddedVariableRows rows={form.added} kept={kept} onChange={setAdded} />
      </FieldSet>
      {problem ? <p className="settings-note settings-note-failed">{t[problem]}</p> : null}
      <div className="sub-page-foot">
        <Button type="submit" data-variant="solid">
          {label}
        </Button>
      </div>
    </form>
  );
}

/** The headers, a row each: the name and the value, kept as they are written (a key as ${NAME}). */
function HeaderRows({
  rows,
  onChange,
}: {
  rows: HeaderRow[];
  onChange: (rows: (now: HeaderRow[]) => HeaderRow[]) => void;
}) {
  const t = useMessages();
  const edit = (at: number, key: keyof HeaderRow) => (value: string) =>
    onChange((now) => now.map((row, index) => (index === at ? { ...row, [key]: value } : row)));
  return (
    <FieldSet className="form-field header-rows">
      <FieldLegend>{t.headersField}</FieldLegend>
      {rows.map((row, index) => (
        // The rows have no ids of their own; one is only ever added at the end or taken out with its own button.
        <div className="header-row" key={index}>
          <Input
            value={row.name}
            onValueChange={edit(index, 'name')}
            placeholder="Authorization"
            aria-label={t.headerName}
            autoComplete="off"
            spellCheck={false}
          />
          <Input
            value={row.value}
            onValueChange={edit(index, 'value')}
            placeholder="Bearer ${TOKEN}"
            aria-label={t.headerValue}
            autoComplete="off"
            spellCheck={false}
          />
          <Button
            type="button"
            data-variant="ghost"
            className="icon-button"
            aria-label={t.removeHeader}
            onClick={() =>
              onChange((now) => (now.length > 1 ? now.filter((_, at) => at !== index) : [{ name: '', value: '' }]))
            }
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        data-variant="ghost"
        className="header-add"
        onClick={() => onChange((now) => [...now, { name: '', value: '' }])}
      >
        <Plus aria-hidden="true" />
        {t.addHeader}
      </Button>
    </FieldSet>
  );
}

/** Variables added on the form, a row each: the name, the value (hidden) and the button that takes the row out. */
function AddedVariableRows({
  rows,
  kept,
  onChange,
}: {
  rows: VariableRow[];
  kept: readonly string[];
  onChange: (rows: (now: VariableRow[]) => VariableRow[]) => void;
}) {
  const t = useMessages();
  const edit = (at: number, key: keyof VariableRow) => (value: string) =>
    onChange((now) => now.map((row, index) => (index === at ? { ...row, [key]: value } : row)));
  return (
    <>
      {rows.map((row, index) => (
        // The rows have no ids of their own; one is only ever added at the end or taken out with its own button.
        <div className="header-row" key={index}>
          <Input
            value={row.name}
            onValueChange={edit(index, 'name')}
            placeholder="TOKEN"
            aria-label={t.name}
            autoComplete="off"
            spellCheck={false}
          />
          <ValueInput
            value={row.value}
            onChange={edit(index, 'value')}
            placeholder={kept.includes(row.name.trim()) ? t.keptValue : t.variableValue}
            label={t.variableValueOf(row.name.trim() || t.variables)}
          />
          <Button
            type="button"
            data-variant="ghost"
            className="icon-button"
            aria-label={t.removeVariableRow}
            onClick={() =>
              onChange((now) => (now.length > 1 ? now.filter((_, at) => at !== index) : [{ name: '', value: '' }]))
            }
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        data-variant="ghost"
        className="header-add"
        onClick={() => onChange((now) => [...now, { name: '', value: '' }])}
      >
        <Plus aria-hidden="true" />
        {t.addVariable}
      </Button>
    </>
  );
}

/** A variable's value, hidden as it is typed. */
function ValueInput({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
}) {
  const t = useMessages();
  return (
    <PasswordInput value={value} onValueChange={onChange} autoComplete="off">
      <PasswordInputControl placeholder={placeholder} aria-label={label} />
      <PasswordInputToggle aria-label={t.showValue}>
        {(state) => (state.visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />)}
      </PasswordInputToggle>
    </PasswordInput>
  );
}

/** A variable: its name and value typed to add one, or a new value typed for one kept (`name`). */
function VariableForm({
  name: kept,
  submit,
  onSave,
}: {
  name?: string;
  submit: string;
  onSave: (name: string, value: string) => Promise<boolean>;
}) {
  const t = useMessages();
  const [name, setName] = useState(kept ?? '');
  const [value, setValue] = useState('');
  const typed = name.trim();
  const ready = VARIABLE_NAME.test(typed) && value !== '';
  return (
    <form
      className="settings-form grouped-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (ready && (await onSave(typed, value))) setValue('');
      }}
    >
      <LabeledField label={t.name}>
        <Input
          value={name}
          onValueChange={setName}
          placeholder="TOKEN"
          disabled={kept !== undefined}
          autoComplete="off"
          spellCheck={false}
        />
      </LabeledField>
      <LabeledField label={t.variableValue}>
        <ValueInput
          value={value}
          onChange={setValue}
          placeholder={kept ? t.keptValue : ''}
          label={t.variableValueOf(typed || t.variables)}
        />
      </LabeledField>
      <div className="sub-page-foot">
        <Button type="submit" data-variant="solid" disabled={!ready}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

/** A plugin folder's path: typed to add one, or changed (`from` the path it has now). */
function PluginFolderForm({
  from = '',
  submit,
  onSave,
}: {
  from?: string;
  submit: string;
  onSave: (path: string) => Promise<boolean>;
}) {
  const t = useMessages();
  const [path, setPath] = useState(from);
  const typed = path.trim();
  return (
    <form
      className="settings-form grouped-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (typed && typed !== from && (await onSave(typed)) && !from) setPath('');
      }}
    >
      <LabeledField label={t.pluginFolder}>
        <Input value={path} onValueChange={setPath} placeholder="/Users/me/plugins/example" />
      </LabeledField>
      <div className="sub-page-foot">
        <Button type="submit" data-variant="solid" disabled={!typed || typed === from}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

/** A skill's own page: its description and instructions read whole, to change, and removing it. */
function SkillPage({
  name,
  client,
  change,
  onRemoved,
}: {
  name: string;
  client: SettingsClient;
  change: (made: Promise<SettingsChange>) => Promise<boolean>;
  onRemoved: () => void;
}) {
  const t = useMessages();
  const [skill, setSkill] = useState<Skill | null | 'reading'>('reading');
  useEffect(() => {
    let stopped = false;
    client.skill(name).then(
      (found) => {
        if (!stopped) setSkill(found);
      },
      () => {
        if (!stopped) setSkill(null);
      },
    );
    return () => {
      stopped = true;
    };
  }, [client, name]);

  const remove = (
    <div className="sub-page-foot">
      <Twice
        label={t.delete}
        again={t.deleteAgain}
        onPress={async () => {
          if (await change(client.removeSkill(name))) onRemoved();
        }}
      />
    </div>
  );
  if (skill === 'reading') return <WaveLoading label={t.loading} />;
  if (skill === null) {
    return (
      <>
        <p className="settings-note settings-note-failed">{t.skillUnreadable}</p>
        {remove}
      </>
    );
  }
  return (
    <>
      <SkillForm
        initial={skill}
        fixedName
        submit={t.save}
        onSave={async (next) => {
          const done = await change(client.editSkill(next));
          if (done) setSkill(next);
          return done;
        }}
      />
      {remove}
    </>
  );
}

/** A skill's name, when to use it and its instructions: typed to add one, or changed with its name kept. */
function SkillForm({
  initial,
  fixedName = false,
  submit,
  onSave,
}: {
  initial: Skill;
  fixedName?: boolean;
  submit: string;
  onSave: (skill: Skill) => Promise<boolean>;
}) {
  const t = useMessages();
  const [skill, setSkill] = useState<Skill>(initial);
  const set = (key: keyof Skill) => (value: string) => setSkill((now) => ({ ...now, [key]: value }));
  const typed = { name: skill.name.trim(), description: skill.description.trim(), body: skill.body };
  const unchanged =
    typed.name === initial.name && typed.description === initial.description && typed.body === initial.body;
  const ready = typed.name !== '' && typed.description !== '' && typed.body.trim() !== '' && !unchanged;
  return (
    <form
      className="settings-form grouped-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (ready) await onSave(typed);
      }}
    >
      <LabeledField label={t.skillName}>
        <Input
          value={skill.name}
          onValueChange={set('name')}
          placeholder="weekly-review"
          disabled={fixedName}
          autoComplete="off"
          spellCheck={false}
        />
      </LabeledField>
      <LabeledField label={t.skillDescription}>
        <Input value={skill.description} onValueChange={set('description')} />
      </LabeledField>
      <LabeledField label={t.skillBody}>
        <Textarea className="skill-body" value={skill.body} onValueChange={set('body')} rows={12} />
      </LabeledField>
      <div className="sub-page-foot">
        <Button type="submit" data-variant="solid" disabled={!ready}>
          {submit}
        </Button>
      </div>
    </form>
  );
}

/** A button that acts on its second press, a few seconds apart at most. */
export function Twice({
  label,
  again,
  onPress,
  disabled = false,
}: {
  label: string;
  again: string;
  onPress: () => unknown;
  disabled?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 4_000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <Button
      type="button"
      data-variant={armed ? undefined : 'secondary'}
      data-armed={armed ? '' : undefined}
      disabled={disabled}
      onClick={() => {
        if (!armed) return setArmed(true);
        setArmed(false);
        void onPress();
      }}
    >
      {armed ? again : label}
    </Button>
  );
}
