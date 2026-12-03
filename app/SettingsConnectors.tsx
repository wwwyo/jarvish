// The settings window's Connectors section: what the owner adds to Jarvis, in one place with a tab for each kind,
// as macOS's own settings list them. Plugins come first: the plugins the owner's own Claude Code has, carried over
// (PluginPicker.tsx), and plugin folders added here. Then MCP servers: the ones the owner added and the ones plugins
// bring, each row opening the server's own page with its tools (each set to ask every time or always allow, or the
// whole server to 「全部OK」) and, for an added one, its resources (each switched to be loaded at every start,
// wrapper/always.ts). Then skills. These are Jarvis's own, not Claude Code's MCP servers or
// claude.ai's connectors. The owner's own clicks here are the yes, so nothing is asked on the card; removing a server,
// a plugin folder or a skill takes a second press.
import { Button } from '@ui-sdk/react/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from '@ui-sdk/react/segmented-control';
import { Switch, SwitchThumb } from '@ui-sdk/react/switch';
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs';
import { Textarea } from '@ui-sdk/react/textarea';
import { ChevronLeft, ChevronRight, Plus, Puzzle, Server } from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react';

import type { AlwaysItem } from '../wrapper/always.ts';
import type { AddedServer, PluginServerView, SettingsView } from '../wrapper/events.ts';
import { LabeledField, SelectField } from './form-parts.tsx';
import { type Messages, useMessages } from './i18n/index.ts';
import { PluginPicker } from './PluginPicker.tsx';
import {
  ALL_TOOLS,
  askingOf,
  EMPTY_FORM,
  type FormProblem,
  type ServerForm,
  serverInput,
  whereOf,
} from './settings-form.ts';
import {
  type Connection,
  readAlways,
  saveAlways,
  type ServerInside,
  type ServerSource,
  type SettingsChange,
  type SettingsClient,
} from './wrapper.ts';

/** How a key is written, shown as an example. */
// The ${NAME} form is meant literally.
const KEY_EXAMPLE = 'Bearer ${NOTION_TOKEN}';

const TABS = ['plugins', 'mcp', 'skills'] as const;
type Tab = (typeof TABS)[number];

/** Where the section is: a tab's list, or a page inside it (a server's page, or a form to add one). */
type Page =
  | { kind: 'list' }
  | { kind: 'server'; name: string; source: ServerSource }
  | { kind: 'add-server' }
  | { kind: 'add-plugin' };

/** What a change came to, in the owner's language when the wrapper gave no words. */
function answerText(answer: SettingsChange, t: Messages): { text: string; failed: boolean } {
  if ('message' in answer) return { text: answer.message, failed: false };
  return { text: 'error' in answer ? answer.error : t.changeFailed(answer.status), failed: true };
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
  const [note, setNote] = useState<{ text: string; failed: boolean } | null>(null);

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
      setNote({ text: t.settingsUnreadable, failed: true });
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
        const answer = await made;
        const shownAnswer = answerText(answer, t);
        setNote(shownAnswer);
        if (!shownAnswer.failed) await load();
        return !shownAnswer.failed;
      } catch (error) {
        console.warn('[jarvis] settings:', error);
        setNote({ text: t.failed, failed: true });
        return false;
      }
    },
    [load, t],
  );

  const server =
    page.kind === 'server' && page.source === 'added'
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
        <p className="settings-sub">{t.appliesNext}</p>
        {note ? (
          <p className={note.failed ? 'settings-note settings-note-failed' : 'settings-note'} role="status">
            {note.text}
          </p>
        ) : null}
        <TabsPanel value="plugins" className="connector-panel">
          {page.kind === 'add-plugin' ? (
            <SubPage back={t.tabPlugins} onBack={list} title={t.addPlugin}>
              <AddPlugin
                onAdd={async (path) => {
                  const added = await change(client.addPlugin(path));
                  if (added) setPage({ kind: 'list' });
                  return added;
                }}
              />
            </SubPage>
          ) : (
            <>
              <PluginPicker
                connection={connection}
                t={t}
                shown={shown}
                onAdd={() => {
                  setNote(null);
                  setPage({ kind: 'add-plugin' });
                }}
              />
              {settings && settings.plugins.length > 0 ? (
                <section className="settings-group" aria-labelledby="plugins-added">
                  <h3 id="plugins-added">{t.pluginsAdded}</h3>
                  <ul className="grouped">
                    {settings.plugins.map((path) => (
                      <li key={path} className="grouped-row">
                        <code className="settings-where">{path}</code>
                        <Twice
                          label={t.remove}
                          again={t.removeAgain}
                          onPress={() => change(client.removePlugin(path))}
                        />
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </>
          )}
        </TabsPanel>
        <TabsPanel value="mcp" className="connector-panel">
          {!settings ? (
            <p className="settings-empty">{t.loading}</p>
          ) : page.kind === 'server' && server ? (
            <SubPage back={t.serverBack} onBack={list} title={server.name}>
              <ServerPage
                key={server.name}
                server={server}
                connection={connection}
                client={client}
                change={change}
                onRemoved={list}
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
          ) : page.kind === 'add-server' ? (
            <SubPage back={t.serverBack} onBack={list} title={t.addServer}>
              <AddServer
                onAdd={async (added) => {
                  const done = await change(client.addServer(added));
                  if (done) setPage({ kind: 'server', name: added.name, source: 'added' });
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
                          <small>{t.fromPlugin(askingOf(each, t))}</small>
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
            </>
          )}
        </TabsPanel>
        <TabsPanel value="skills" className="connector-panel">
          {!settings ? (
            <p className="settings-empty">{t.loading}</p>
          ) : settings.skills.length === 0 ? (
            <p className="settings-empty">{t.none}</p>
          ) : (
            <ul className="grouped">
              {settings.skills.map((skill) => (
                <li key={skill.name} className="grouped-row">
                  <span className="grouped-text">
                    <strong>{skill.name}</strong>
                    <small>{skill.description}</small>
                  </span>
                  <Twice
                    label={t.delete}
                    again={t.deleteAgain}
                    onPress={() => change(client.removeSkill(skill.name))}
                  />
                </li>
              ))}
            </ul>
          )}
          <p className="settings-sub">{t.skillsByAsking}</p>
        </TabsPanel>
      </Tabs>
    </>
  );
}

/** A page inside a tab, with the way back to the tab's list at its top, as in macOS's settings. */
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
        <button type="button" className="link with-icon sub-page-back" onClick={onBack}>
          <ChevronLeft size={15} aria-hidden />
          {back}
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
}: {
  server?: AddedServer;
  plugin?: PluginServerView;
  connection: Connection;
  client: SettingsClient;
  change: (made: Promise<SettingsChange>) => Promise<boolean>;
  onRemoved: () => void;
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
  const headers = Object.keys(server?.headers ?? {});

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

  /** One change at a time, so each starts from what the wrapper last answered. */
  const switchTool = async (tool: string, on: boolean) => {
    if (busy) return;
    setBusy(true);
    await change(on ? client.allowTool(name, tool, source) : client.askAgain(name, tool, source));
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
      ) : (
        <p className="settings-sub">{t.pluginServerAbout(plugin?.plugin ?? name)}</p>
      )}
      <section className="settings-group" aria-labelledby="server-tools" aria-busy={inside === 'reading'}>
        <h3 id="server-tools">{t.serverTools}</h3>
        <ul className="grouped">
          <li className="grouped-row">
            <ToggleRow
              label={t.serverAllTools}
              checked={all}
              disabled={busy}
              onChange={(on) => void switchTool(ALL_TOOLS, on)}
            />
          </li>
          {tools.map((tool) => (
            <li key={tool.name} className="grouped-row" data-off={all ? '' : undefined}>
              <ToolLevelRow
                label={tool.title ?? tool.name}
                description={tool.description}
                aria={t.serverToolLevel(tool.name)}
                always={all || allowed.includes(tool.name)}
                disabled={busy || all}
                onChange={(always) => void switchTool(tool.name, always)}
              />
            </li>
          ))}
        </ul>
        {inside === 'reading' ? <p className="settings-empty">{t.serverReading}</p> : null}
        {inside !== 'reading' && 'unreachable' in inside ? (
          <p className="settings-note settings-note-failed">{t.serverUnreachable(inside.unreachable)}</p>
        ) : null}
        {inside !== 'reading' && 'tools' in inside && inside.tools.length === 0 ? (
          <p className="settings-empty">{t.serverNoTools}</p>
        ) : null}
      </section>
      {source === 'added' && inside !== 'reading' && 'resources' in inside ? (
        <section className="settings-group" aria-labelledby="server-resources">
          <h3 id="server-resources">{t.serverResources}</h3>
          {inside.resources.length === 0 ? (
            <p className="settings-empty">{t.serverNoResources}</p>
          ) : (
            <>
              <ul className="grouped">
                {inside.resources.map((resource) => (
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
              <p className="settings-sub">{t.serverAlwaysAbout}</p>
            </>
          )}
          {alwaysFailed ? <p className="settings-note settings-note-failed">{alwaysFailed}</p> : null}
        </section>
      ) : null}
      {server ? (
        <div className="sub-page-foot">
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

function AddServer({ onAdd }: { onAdd: (server: AddedServer) => Promise<boolean> }) {
  const t = useMessages();
  const [form, setForm] = useState<ServerForm>(EMPTY_FORM);
  const [problem, setProblem] = useState<FormProblem | null>(null);
  const set = (key: keyof ServerForm) => (value: string) => setForm((now) => ({ ...now, [key]: value }));
  const stdio = form.type === 'stdio';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const read = serverInput(form);
    if ('problem' in read) return setProblem(read.problem);
    setProblem(null);
    if (await onAdd(read.server)) setForm(EMPTY_FORM);
  };

  return (
    <form className="settings-form grouped-form" onSubmit={submit}>
      <LabeledField label={t.name}>
        <Input value={form.name} onValueChange={set('name')} placeholder="notion" />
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
          <LabeledField label={t.headersField}>
            <Textarea value={form.headers} onValueChange={set('headers')} rows={2} />
          </LabeledField>
        </>
      )}
      <p className="settings-sub">{t.keyHint(KEY_EXAMPLE)}</p>
      {problem ? <p className="settings-note settings-note-failed">{t[problem]}</p> : null}
      <div className="sub-page-foot">
        <Button type="submit" data-variant="solid">
          {t.add}
        </Button>
      </div>
    </form>
  );
}

function AddPlugin({ onAdd }: { onAdd: (path: string) => Promise<boolean> }) {
  const t = useMessages();
  const [path, setPath] = useState('');
  return (
    <form
      className="settings-form grouped-form"
      onSubmit={async (event) => {
        event.preventDefault();
        if (path.trim() && (await onAdd(path.trim()))) setPath('');
      }}
    >
      <LabeledField label={t.pluginFolder}>
        <Input value={path} onValueChange={setPath} placeholder="/Users/me/plugins/example" />
      </LabeledField>
      <div className="sub-page-foot">
        <Button type="submit" data-variant="solid" disabled={!path.trim()}>
          {t.add}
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
