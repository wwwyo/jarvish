import { Button } from '@ui-sdk/react/button';
import { Meter, MeterIndicator, MeterLabel, MeterTrack, MeterValue } from '@ui-sdk/react/meter';

import { type UiBlock, uiBlockSchema } from '../src/ui/blocks.ts';

export function Blocks({ blocks, onChoose }: { blocks: UiBlock[]; onChoose: (text: string) => void }) {
  return (
    <div className="blocks">
      {blocks.map((block, index) => {
        if (!uiBlockSchema.safeParse(block).success) return null;
        return <Block key={index} block={block} onChoose={onChoose} />;
      })}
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
            <li key={index}>{item}</li>
          ))}
        </ul>
      );
  }
}
