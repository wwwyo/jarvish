// Jarvis が show_ui で出した部品を描く。部品の型は src/ui/blocks.ts と共有する。
import type { FlueConversationPart } from '@flue/sdk';
import { Button } from '@ui-sdk/react/button';
import { Meter, MeterIndicator, MeterLabel, MeterTrack, MeterValue } from '@ui-sdk/react/meter';
import * as v from 'valibot';
import { SHOW_UI_TOOL, showUiInputSchema, type UiBlock } from '../src/ui/blocks.ts';

type ToolPart = Extract<FlueConversationPart, { type: 'dynamic-tool' }>;

export function Blocks({ part, onChoose }: { part: ToolPart; onChoose: (text: string) => void }) {
  if (part.toolName !== SHOW_UI_TOOL) return null;
  // 入力はモデルが書いたもの。agent 側でも検証済みだが、描く前にもう一度形を確かめる。
  const parsed = v.safeParse(showUiInputSchema, part.input);
  if (!parsed.success) return null;
  return (
    <div className="blocks">
      {parsed.output.blocks.map((block, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: one tool call's blocks are fixed once written and never reorder
        <Block key={index} block={block} onChoose={onChoose} />
      ))}
    </div>
  );
}

function Block({ block, onChoose }: { block: UiBlock; onChoose: (text: string) => void }) {
  switch (block.type) {
    case 'choices':
      return (
        <div className="choices">
          {block.options.map((option) => (
            <Button key={option} onClick={() => onChoose(option)}>
              {option}
            </Button>
          ))}
        </div>
      );
    case 'meter':
      return (
        <Meter value={block.value} min={block.min} max={block.max}>
          <MeterLabel>{block.label}</MeterLabel>
          <MeterValue />
          <MeterTrack>
            <MeterIndicator />
          </MeterTrack>
        </Meter>
      );
    case 'list':
      return (
        <ul className="list">
          {block.items.map((item, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: items may repeat and never reorder once written
            <li key={index}>{item}</li>
          ))}
        </ul>
      );
  }
}
