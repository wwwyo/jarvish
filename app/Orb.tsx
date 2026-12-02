// The assistant at the top of the panel: one round shape whose colour and movement say what Jarvis is doing
// (idle, thinking, working a step such as a search, answering, waiting on the owner). The words for the step
// itself are in the panel's bottom-left corner (StatusBar.tsx).
import type { OrbState } from './conversation.ts';

const WORDS: Record<OrbState, string> = {
  offline: 'つないでいます',
  idle: '待機中',
  thinking: '考えています',
  working: '作業しています',
  answering: '答えています',
  waiting: 'あなたの返事を待っています',
};

export function Orb({ state, small = false }: { state: OrbState; small?: boolean }) {
  return (
    <div
      className="orb"
      data-state={state}
      data-small={small ? '' : undefined}
      role="img"
      aria-label={`Jarvis: ${WORDS[state]}`}
    >
      <span className="orb-ring" aria-hidden />
      <span className="orb-core" aria-hidden />
      <span className="orb-orbit" aria-hidden />
    </div>
  );
}
