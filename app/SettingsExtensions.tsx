// The settings window's first section: the MCP servers, Claude Code plugins and skills the owner added to
// Jarvis (not Claude Code's own MCP servers or claude.ai's connectors), and which tools of each server run
// without asking. The owner's own clicks here are the yes, so nothing is asked on the card; a change that adds,
// removes or loosens anything takes a second press.
import { Button } from '@ui-sdk/react/button';
import { Input } from '@ui-sdk/react/input';
import { Textarea } from '@ui-sdk/react/textarea';
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useState } from 'react';
import type { AddedServer, SettingsView } from '../wrapper/events.ts';
import { ALL_TOOLS, askingOf, EMPTY_FORM, type ServerForm, serverInput, whereOf } from './settings-form.ts';
import type { SettingsChange, SettingsClient } from './wrapper.ts';

/** How a key is written, shown as an example. */
// biome-ignore lint/suspicious/noTemplateCurlyInString: the ${NAME} form is meant literally
const KEY_EXAMPLE = 'Bearer ${NOTION_TOKEN}';

export function ExtensionsSection({ client, shown }: { client: SettingsClient; shown: number }) {
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [note, setNote] = useState<{ text: string; failed: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      setSettings(await client.read());
    } catch (error) {
      console.warn('[jarvis] settings:', error);
      setNote({ text: '設定を読めませんでした。Jarvis が動いているか確かめてください。', failed: true });
    }
  }, [client]);

  // Read again each time the window is shown, since Jarvis may have changed something in the talk.
  // biome-ignore lint/correctness/useExhaustiveDependencies: shown only says when to read again
  useEffect(() => {
    void load();
  }, [load, shown]);

  const change = async (made: Promise<SettingsChange>) => {
    try {
      const answer = await made;
      setNote('error' in answer ? { text: answer.error, failed: true } : { text: answer.message, failed: false });
      if (!('error' in answer)) await load();
      return !('error' in answer);
    } catch (error) {
      console.warn('[jarvis] settings:', error);
      setNote({ text: 'うまくいきませんでした。', failed: true });
      return false;
    }
  };

  return (
    <>
      <p className="settings-sub">変更は、次に Jarvis に話しかけたときから効きます。</p>
      {note ? (
        <p className={note.failed ? 'settings-note settings-note-failed' : 'settings-note'} role="status">
          {note.text}
        </p>
      ) : null}
      {!settings ? (
        <p className="settings-empty">読み込んでいます…</p>
      ) : (
        <>
          <section className="settings-group" aria-labelledby="mcp-servers">
            <h3 id="mcp-servers">MCP サーバー</h3>
            {settings.mcpServers.length === 0 ? <p className="settings-empty">まだありません。</p> : null}
            {settings.mcpServers.map((server) => (
              <ServerCard key={server.name} server={server} client={client} change={change} />
            ))}
            <AddServer onAdd={(server) => change(client.addServer(server))} />
          </section>
          <section className="settings-group" aria-labelledby="plugins">
            <h3 id="plugins">Claude Code のプラグイン</h3>
            {settings.plugins.length === 0 ? <p className="settings-empty">まだありません。</p> : null}
            <ul className="settings-list">
              {settings.plugins.map((path) => (
                <li key={path} className="settings-row">
                  <code>{path}</code>
                  <Twice
                    label="外す"
                    again="もう一度押すと外します"
                    onPress={() => change(client.removePlugin(path))}
                  />
                </li>
              ))}
            </ul>
            <AddPlugin onAdd={(path) => change(client.addPlugin(path))} />
          </section>
          <section className="settings-group" aria-labelledby="skills">
            <h3 id="skills">スキル</h3>
            {settings.skills.length === 0 ? <p className="settings-empty">まだありません。</p> : null}
            <ul className="settings-list">
              {settings.skills.map((skill) => (
                <li key={skill.name} className="settings-row">
                  <span>
                    <strong>{skill.name}</strong>
                    <span className="settings-sub">{skill.description}</span>
                  </span>
                  <Twice
                    label="消す"
                    again="もう一度押すと消します"
                    onPress={() => change(client.removeSkill(skill.name))}
                  />
                </li>
              ))}
            </ul>
            <p className="settings-sub">スキルを足す・書き直すときは、Jarvis に頼んでください。</p>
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
  const [tool, setTool] = useState('');
  const allowed = server.allowed ?? [];
  const headers = Object.keys(server.headers ?? {});
  return (
    <article className="settings-card">
      <div className="settings-row">
        <span>
          <strong>{server.name}</strong> <span className="settings-sub">{server.type}</span>
        </span>
        <Twice label="外す" again="もう一度押すと外します" onPress={() => change(client.removeServer(server.name))} />
      </div>
      <code className="settings-where">{whereOf(server)}</code>
      {headers.length > 0 ? <p className="settings-sub">ヘッダー: {headers.join(', ')}</p> : null}
      {server.env && server.env.length > 0 ? (
        <p className="settings-sub">渡す環境変数: {server.env.join(', ')}</p>
      ) : null}
      <p className="settings-asking">{askingOf(server)}</p>
      {allowed.length > 0 ? (
        <ul className="settings-list">
          {allowed.map((name) => (
            <li key={name} className="settings-row">
              <span>{name === ALL_TOOLS ? 'すべての道具' : name}: 確認なし</span>
              <Button
                type="button"
                data-variant="secondary"
                onClick={() => void change(client.askAgain(server.name, name))}
              >
                毎回確認に戻す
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
          aria-label={`${server.name} で確認なしにする道具の名前`}
          placeholder="道具の名前（すべてなら *）"
          value={tool}
          onValueChange={setTool}
        />
        <Twice
          label="確認なしにする"
          again="もう一度押すと確認なしにします"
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
  const [form, setForm] = useState<ServerForm>(EMPTY_FORM);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (key: keyof ServerForm) => (value: string) => setForm((now) => ({ ...now, [key]: value }));
  const stdio = form.type === 'stdio';

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const read = serverInput(form);
    if ('error' in read) return setProblem(read.error);
    setProblem(null);
    if (await onAdd(read.server)) setForm(EMPTY_FORM);
  };

  return (
    <details className="settings-add">
      <summary>MCP サーバーを足す</summary>
      <form className="settings-form" onSubmit={submit}>
        <Field label="名前">
          {(id) => <Input id={id} value={form.name} onValueChange={set('name')} placeholder="notion" />}
        </Field>
        <Field label="つなぎ方">
          {(id) => (
            <select id={id} value={form.type} onChange={(event) => set('type')(event.currentTarget.value)}>
              <option value="http">http</option>
              <option value="sse">sse</option>
              <option value="stdio">stdio（Mac で起動する）</option>
            </select>
          )}
        </Field>
        {stdio ? (
          <>
            <Field label="コマンド">
              {(id) => <Input id={id} value={form.command} onValueChange={set('command')} placeholder="npx" />}
            </Field>
            <Field label="引数（1 行に 1 つ）">
              {(id) => <Textarea id={id} value={form.args} onValueChange={set('args')} rows={3} />}
            </Field>
            <Field label="渡す環境変数の名前">
              {(id) => <Input id={id} value={form.env} onValueChange={set('env')} placeholder="SERVICE_API_KEY" />}
            </Field>
          </>
        ) : (
          <>
            <Field label="URL">
              {(id) => (
                <Input id={id} value={form.url} onValueChange={set('url')} placeholder="https://mcp.example.com/mcp" />
              )}
            </Field>
            <Field label="ヘッダー（1 行に「名前: 値」）">
              {(id) => <Textarea id={id} value={form.headers} onValueChange={set('headers')} rows={2} />}
            </Field>
          </>
        )}
        <p className="settings-sub">鍵の値はそのまま書かず、環境変数の名前で書きます（例: {KEY_EXAMPLE}）。</p>
        {problem ? <p className="settings-note settings-note-failed">{problem}</p> : null}
        <Button type="submit">足す</Button>
      </form>
    </details>
  );
}

function AddPlugin({ onAdd }: { onAdd: (path: string) => Promise<boolean> }) {
  const [path, setPath] = useState('');
  return (
    <details className="settings-add">
      <summary>プラグインを足す</summary>
      <form
        className="settings-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (path.trim() && (await onAdd(path.trim()))) setPath('');
        }}
      >
        <Field label="フォルダ（絶対パス、.claude-plugin/plugin.json があるもの）">
          {(id) => <Input id={id} value={path} onValueChange={setPath} placeholder="/Users/me/plugins/example" />}
        </Field>
        <Button type="submit" disabled={!path.trim()}>
          足す
        </Button>
      </form>
    </details>
  );
}

/** A form field with its label tied to its control. */
function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="settings-field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}

/** A button that acts on its second press, a few seconds apart at most. */
function Twice({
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
