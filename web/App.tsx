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

  const send = async (text: string) => {
    const message = text.trim();
    if (!message) return;
    await agent.sendMessage(message);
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
      {agent.status === 'error' ? <p className="error">つながりませんでした。少し待ってから送り直してください。</p> : null}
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
