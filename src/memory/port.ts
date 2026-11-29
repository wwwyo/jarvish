// 記憶の差し込み口。記憶そのものは jarvish に入れない（別リポジトリで作る）。
//
// 外部の記憶をつなぐときは MemoryPort を実装し、src/memory/use-memory.ts の memory を差し替える。
// Jarvis（src/agents/jarvis.ts）は useMemory() を呼ぶだけで、どの実装かを知らない。
import type { McpConnectionDefinition } from '@flue/runtime';

export interface MemoryPort {
  /**
   * いま届いたメッセージに関係する記憶を、モデルに渡す文章で返す。無ければ null。
   * メッセージが届くたび、モデルが読む前に呼ばれる（useAgentStart）。
   */
  recall(input: { conversationId: string; message: string }): Promise<string | null>;

  /**
   * 記憶を書く・探す tool を Jarvis に持たせるなら、その MCP server への接続。
   * 何を覚えるかはモデルがその tool を呼んで決める。
   */
  connection?: McpConnectionDefinition;
}

/** 記憶をつながない状態。いまの既定。 */
export const noMemory: MemoryPort = {
  async recall() {
    return null;
  },
};
