// The settings window's first section: the MCP servers, Claude Code plugins and skills the owner added to
// Jarvis (not Claude Code's own MCP servers or claude.ai's connectors), and which tools of each server run
// without asking. The owner's own clicks here are the yes, so nothing is asked on the card; a change that adds,
// removes or loosens anything takes a second press.
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { Textarea } from '@ui-sdk/react/textarea';
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useState } from 'react';
import type { AddedServer, SettingsView } from '../wrapper/events.ts';
import { type Messages, useMessages } from './i18n/index.ts';
import {
  ALL_TOOLS,
  askingOf,
  EMPTY_FORM,
  type FormProblem,
  type ServerForm,
  serverInput,
  whereOf,
} from './settings-form.ts';
import type { SettingsChange, SettingsClient } from './wrapper.ts';

/** How a key is written, shown as an example. */
// biome-ignore lint/suspicious/noTemplateCurlyInString: the ${NAME} form is meant literally
const KEY_EXAMPLE = 'Bearer ${NOTION_TOKEN}';

/** What a change came to, in the owner's language when the wrapper gave no words. */
function answerText(answer: SettingsChange, t: Messages): { text: string; failed: boolean } {
  if ('message' in answer) return { text: answer.message, failed: false };
  return { text: 'error' in answer ? answer.error : t.changeFailed(answer.status), failed: true };
}

export function ExtensionsSection({ client, shown }: { client: SettingsClient; shown: number }) {
  const t = useMessages();
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [note, setNote] = useState<{ text: string; failed: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      setSettings(await client.read());
    } catch (error) {
      console.warn('[jarvis] settings:', error);
      setNote({ text: t.settingsUnreadable, failed: true });
    }
  }, [client, t]);

  // Read again each time the window is shown, since Jarvis may have changed something in the talk.
  // biome-ignore lint/correctness/useExhaustiveDependencies: shown only says when to read again
  useEffect(() => {
    void load();
  }, [load, shown]);

  const change = async (made: Promise<SettingsChange>) => {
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
  };

  return (
    <>
      <p className="settings-sub">{t.appliesNext}</p>
      {note ? (
        <p className={note.failed ? 'settings-note settings-note-failed' : 'settings-note'} role="status">
          {note.text}
        </p>
      ) : null}
      {!settings ? (
        <p className="settings-empty">{t.loading}</p>
      ) : (
        <>
          <section className="settings-group" aria-labelledby="mcp-servers">
            <h3 id="mcp-servers">{t.mcpServers}</h3>
            {settings.mcpServers.length === 0 ? <p className="settings-empty">{t.none}</p> : null}
            {settings.mcpServers.map((server) => (
              <ServerCard key={server.name} server={server} client={client} change={change} />
            ))}
            <AddServer onAdd={(server) => change(client.addServer(server))} />
          </section>
          <section className="settings-group" aria-labelledby="plugins">
            <h3 id="plugins">{t.plugins}</h3>
            {settings.plugins.length === 0 ? <p className="settings-empty">{t.none}</p> : null}
            <ul className="settings-list">
              {settings.plugins.map((path) => (
                <li key={path} className="settings-row">
                  <code>{path}</code>
                  <Twice label={t.remove} again={t.removeAgain} onPress={() => change(client.removePlugin(path))} />
                </li>
              ))}
            </ul>
            <AddPlugin onAdd={(path) => change(client.addPlugin(path))} />
          </section>
          <section className="settings-group" aria-labelledby="skills">
            <h3 id="skills">{t.skills}</h3>
            {settings.skills.length === 0 ? <p className="settings-empty">{t.none}</p> : null}
            <ul className="settings-list">
              {settings.skills.map((skill) => (
                <li key={skill.name} className="settings-row">
                  <span>
                    <strong>{skill.name}</strong>
                    <span className="settings-sub">{skill.description}</span>
                  </span>
                  <Twice
                    label={t.delete}
                    again={t.deleteAgain}
                    onPress={() => change(client.removeSkill(skill.name))}
                  />
                </li>
              ))}
            </ul>
            <p className="settings-sub">{t.skillsByAsking}</p>
          </section>
        </>
      )}
    </>
  );
}

function ServerCard({
  server,
  client,
  change,
}: {
  server: AddedServer;
  client: SettingsClient;
  change: (made: Promise<SettingsChange>) => Promise<boolean>;
}) {
  const t = useMessages();
  const [tool, setTool] = useState('');
  const allowed = server.allowed ?? [];
  const headers = Object.keys(server.headers ?? {});
  return (
    <article className="settings-card">
      <div className="settings-row">
        <span>
          <strong>{server.name}</strong> <span className="settings-sub">{server.type}</span>
        </span>
        <Twice label={t.remove} again={t.removeAgain} onPress={() => change(client.removeServer(server.name))} />
      </div>
      <code className="settings-where">{whereOf(server)}</code>
      {headers.length > 0 ? <p className="settings-sub">{t.headers(headers.join(', '))}</p> : null}
      {server.env && server.env.length > 0 ? (
        <p className="settings-sub">{t.passedVariables(server.env.join(', '))}</p>
      ) : null}
      <p className="settings-asking">{askingOf(server, t)}</p>
      {allowed.length > 0 ? (
        <ul className="settings-list">
          {allowed.map((name) => (
            <li key={name} className="settings-row">
              <span>{t.runsWithoutAsking(name === ALL_TOOLS ? t.allTools : name)}</span>
              <Button
                type="button"
                data-variant="secondary"
                onClick={() => void change(client.askAgain(server.name, name))}
              >
                {t.askEveryTime}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="settings-inline"
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <Input
          aria-label={t.toolToAllowLabel(server.name)}
          placeholder={t.toolPlaceholder}
          value={tool}
          onValueChange={setTool}
        />
        <Twice
          label={t.allow}
          again={t.allowAgain}
          disabled={!tool.trim()}
          onPress={async () => {
            if (await change(client.allowTool(server.name, tool.trim()))) setTool('');
          }}
        />
      </form>
    </article>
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
    <details className="settings-add">
      <summary>{t.addServer}</summary>
      <form className="settings-form" onSubmit={submit}>
        <Field label={t.name}>
          {(id) => <Input id={id} value={form.name} onValueChange={set('name')} placeholder="notion" />}
        </Field>
        <Field label={t.transport}>
          {(id) => (
            <select id={id} value={form.type} onChange={(event) => set('type')(event.currentTarget.value)}>
              <option value="http">http</option>
              <option value="sse">sse</option>
              <option value="stdio">{t.stdioOnMac}</option>
            </select>
          )}
        </Field>
        {stdio ? (
          <>
            <Field label={t.command}>
              {(id) => <Input id={id} value={form.command} onValueChange={set('command')} placeholder="npx" />}
            </Field>
            <Field label={t.args}>
              {(id) => <Textarea id={id} value={form.args} onValueChange={set('args')} rows={3} />}
            </Field>
            <Field label={t.envNames}>
              {(id) => <Input id={id} value={form.env} onValueChange={set('env')} placeholder="SERVICE_API_KEY" />}
            </Field>
          </>
        ) : (
          <>
            <Field label={t.url}>
              {(id) => (
                <Input id={id} value={form.url} onValueChange={set('url')} placeholder="https://mcp.example.com/mcp" />
              )}
            </Field>
            <Field label={t.headersField}>
              {(id) => <Textarea id={id} value={form.headers} onValueChange={set('headers')} rows={2} />}
            </Field>
          </>
        )}
        <p className="settings-sub">{t.keyHint(KEY_EXAMPLE)}</p>
        {problem ? <p className="settings-note settings-note-failed">{t[problem]}</p> : null}
        <Button type="submit">{t.add}</Button>
      </form>
    </details>
  );
}

function AddPlugin({ onAdd }: { onAdd: (path: string) => Promise<boolean> }) {
  const t = useMessages();
  const [path, setPath] = useState('');
  return (
    <details className="settings-add">
      <summary>{t.addPlugin}</summary>
      <form
        className="settings-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (path.trim() && (await onAdd(path.trim()))) setPath('');
        }}
      >
        <Field label={t.pluginFolder}>
          {(id) => <Input id={id} value={path} onValueChange={setPath} placeholder="/Users/me/plugins/example" />}
        </Field>
        <Button type="submit" disabled={!path.trim()}>
          {t.add}
        </Button>
      </form>
    </details>
  );
}

/** A form field with its label tied to its control. */
export function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="settings-field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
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
