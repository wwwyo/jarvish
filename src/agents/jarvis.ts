'use agent';
// Jarvis 本体。いまできるのは、文字で話しかけると、文字と UI の部品で返すことだけ。
//
// - 声の会話（voice/ が使う `voice`）: UI の部品を出さず、話し言葉で返す（src/agents/voice.ts）
// - モデル: 設定（src/settings/）の model。既定は src/settings/models.ts の DEFAULT_MODEL
// - 設定を変える口: MCP（src/mcp/server.ts）。Jarvis 自身も同じ MCP を、ネットワークを通さずに呼ぶ
// - 記憶: useMemory()（src/memory/）。いまは何もつないでいない
// - 作業場: Cloudflare Computer（src/sandboxes/cloudflare-computer.ts）。会話ごとの Durable Object の SQLite に
//   ファイルを持ち、JS のシェル（just-bash）で bash/grep/glob/read/write/edit を使う。native のコマンドと外への通信はない
import { env } from 'cloudflare:workers';
import {
  type AgentProps,
  defineTool,
  useAgentFinish,
  useAgentStart,
  useInstruction,
  useMcpConnection,
  useModel,
  usePersistentState,
  useSandbox,
  useTool,
} from '@flue/runtime';
import { handleMcp } from '../mcp/server.ts';
import { useMemory } from '../memory/use-memory.ts';
import { getComputerSandbox } from '../sandboxes/cloudflare-computer.ts';
import { DEFAULT_MODEL, isKnownModel } from '../settings/models.ts';
import { DEFAULT_SETTINGS, type Settings } from '../settings/schema.ts';
import { settingsStore } from '../settings/store.ts';
import { SHOW_UI_TOOL, showUiInputSchema } from '../ui/blocks.ts';
import { isVoiceConversation, VOICE_INSTRUCTIONS } from './voice.ts';

// 作業場のシェルが Jarvis の Durable Object へ戻ってこられるようにする。消すと最初の bash で落ちる。
export { workspaceHost as cloudflare } from '../sandboxes/cloudflare-computer.ts';

const BASE_INSTRUCTIONS = `あなたは Jarvis。ひとりの持ち主のための個人の AI です。
持ち主が書いたのと同じ言語で、短く答えてください。

返事に UI を添えると早く伝わるとき（選択肢から選んでもらう、量を見せる、項目を並べる）は、
${SHOW_UI_TOOL} を呼んで部品を出し、文章では部品の中身を繰り返さないでください。

あなた自身の設定（使うモデル・考える深さ・追加の指示）は mcp__jarvis__ の tool で読み書きできます。
持ち主に頼まれたときだけ変え、変えたあとは何を変えたかを一言で伝えてください。
モデルと考える深さの変更は、次のメッセージから効きます。

/workspace はこの会話の作業場で、ファイルは残ります。メモや下書きを置いたり、bash で集計したりに使ってください。
シェルは JavaScript で動くもので、npm などの native のコマンドとネットワークは使えません。`;

const showUi = defineTool({
  name: SHOW_UI_TOOL,
  description:
    '返事に UI の部品を添える。choices は押すとその文字が持ち主の返事として届くボタン、meter は範囲のある量、list は項目の列。画面が部品を描くので、出した部品の中身を文章で繰り返さない。',
  input: showUiInputSchema,
  run() {
    return 'shown';
  },
});

export function Jarvis({ id }: AgentProps) {
  // 設定は Worker 全体で 1 つ（JarvisSettings）。会話ごとに写しを持ち、メッセージの入口と
  // 返事の終わりで読み直す。useModel はメッセージを処理し始めた時点の写しを使う（submission 単位）ので、
  // 返事の終わりで読み直しておくと、Jarvis が自分で変えたモデルが次のメッセージから効く。
  const [settings, setSettings] = usePersistentState<Settings>('settings', DEFAULT_SETTINGS);
  const reload = async () => setSettings(await settingsStore().read());
  useAgentStart(reload);
  useAgentFinish(reload);

  // 保存済みのモデルが catalog から消えていると解決の時点で落ち、useAgentStart の読み直しまで届かない。先に既定へ戻す。
  useModel(isKnownModel(settings.model) ? settings.model : DEFAULT_MODEL, { thinkingLevel: settings.thinkingLevel });

  // 外から使うのと同じ MCP server を、Worker の中で直接呼ぶ。URL は形式上必要なだけで、外へは出ない。
  useMcpConnection({
    name: 'jarvis',
    url: 'https://jarvis.internal/mcp',
    fetch: async (input, init) => handleMcp(new Request(input, init)),
  });

  useSandbox(getComputerSandbox({ loader: env.LOADER }));

  // 声の会話（voice/）は画面が無いので、UI の部品を渡さず、話し言葉の指示を足す。チャットの会話はそのまま。
  const voice = isVoiceConversation(id);
  if (!voice) useTool(showUi);
  useMemory(id);

  if (voice) useInstruction(VOICE_INSTRUCTIONS);
  if (settings.instructions.trim()) useInstruction(`## 持ち主が足した指示\n\n${settings.instructions}`);

  return BASE_INSTRUCTIONS;
}
