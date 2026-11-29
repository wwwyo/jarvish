// 文字で話しかけ、文字と UI の部品で返事を受け取る画面。
// 認証は Cloudflare Access の cookie が同じ origin への fetch に付くので、ここでは何もしない。
import { useFlueAgent } from '@flue/react';
import type { FlueConversationMessage } from '@flue/sdk';
import { Button } from '@ui-sdk/react/button';
import { Textarea } from '@ui-sdk/react/textarea';
import { type FormEvent, useState } from 'react';
import { Blocks } from './Blocks.tsx';

// 会話 id。既定は 'main'（1 本の会話を続ける）。?c=<id> で別の会話を開ける。
const conversationId = new URLSearchParams(location.search).get('c') || 'main';

export function App() {
  const agent = useFlueAgent({ url: `/agents/jarvis/${encodeURIComponent(conversationId)}` });
  const [input, setInput] = useState('');
  // 受け付けの返事が届かなかった送信。送り直すときは同じ key を使い、届いていた場合に 2 回目の turn を作らない。
  const [unsent, setUnsent] = useState<{ text: string; key: string } | null>(null);

  const deliver = async (pending: { text: string; key: string }) => {
    setUnsent(pending);
    try {
      await agent.sendMessage(pending.text, { idempotencyKey: pending.key });
      setUnsent(null);
    } catch {
      // 届いたかどうか分からないので、文と key を残して送り直せるようにする。
    }
  };

  const send = async (text: string) => {
    const message = text.trim();
    if (!message) return;
    await deliver({ text: message, key: crypto.randomUUID() });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = input;
    setInput('');
    await send(text);
  };

  const busy = agent.status === 'submitted' || agent.status === 'streaming';

  return (
    <main className="chat">
      <header className="chat-header">Jarvis</header>
      <ol className="messages" aria-live="polite">
        {agent.messages
          .filter((message) => message.display === 'visible')
          .map((message) => (
            <Message key={message.id} message={message} onChoose={send} />
          ))}
      </ol>
      {unsent && !busy ? (
        <div className="error">
          <p>送れたか確かめられませんでした。</p>
          <Button type="button" onClick={() => deliver(unsent)}>
            送り直す
          </Button>
        </div>
      ) : agent.status === 'error' ? (
        <p className="error">つながりませんでした。少し待ってから話しかけてください。</p>
      ) : null}
      <form className="composer" onSubmit={submit}>
        <Textarea
          aria-label="Jarvis へのメッセージ"
          placeholder="話しかける"
          value={input}
          onValueChange={setInput}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) event.currentTarget.form?.requestSubmit();
          }}
          rows={2}
        />
        <Button type="submit" disabled={!input.trim() || busy}>
          送る
        </Button>
      </form>
    </main>
  );
}

function Message({ message, onChoose }: { message: FlueConversationMessage; onChoose: (text: string) => void }) {
  return (
    <li className={`message message-${message.role}`}>
      {message.parts.map((part, index) => {
        const key = `${message.id}-${index}`;
        if (part.type === 'text') return <p key={key}>{part.text}</p>;
        if (part.type === 'dynamic-tool') return <Blocks key={key} part={part} onChoose={onChoose} />;
        return null;
      })}
    </li>
  );
}
