// Jarvis に記憶を持たせる custom hook。いまは noMemory なので何もしない。
import { useAgentStart, useDelivery, useInstruction, useMcpConnection, usePersistentState } from '@flue/runtime';
import { type MemoryPort, noMemory } from './port.ts';

/** 外部の記憶をつなぐときは、ここを MemoryPort の実装に差し替える。 */
const memory: MemoryPort = noMemory;

export function useMemory(conversationId: string): void {
  const delivery = useDelivery();
  const [recalled, setRecalled] = usePersistentState<string | null>('memory.recalled', null);

  useAgentStart(async () => {
    if (delivery.kind !== 'user') return;
    setRecalled(await memory.recall({ conversationId, message: delivery.body }));
  });

  if (recalled) useInstruction(`## 覚えていること\n\n${recalled}`);
  if (memory.connection) useMcpConnection(memory.connection);
}
