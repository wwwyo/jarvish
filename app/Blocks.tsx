// The ready-made parts Jarvis adds with show_ui. Their shape is shared with the wrapper (src/ui/blocks.ts).
import { Button } from '@ui-sdk/react/button';
import { Meter, MeterIndicator, MeterLabel, MeterTrack, MeterValue } from '@ui-sdk/react/meter';
import * as v from 'valibot';
import { type UiBlock, uiBlockSchema } from '../src/ui/blocks.ts';

export function Blocks({ blocks, onChoose }: { blocks: UiBlock[]; onChoose: (text: string) => void }) {
  return (
    <div className="blocks">
      {blocks.map((block, index) => {
        // The wrapper checked them already; check the shape again before drawing.
        if (!v.is(uiBlockSchema, block)) return null;
        // biome-ignore lint/suspicious/noArrayIndexKey: one call's blocks are fixed once written and never reorder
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
            // biome-ignore lint/suspicious/noArrayIndexKey: items may repeat and never reorder once written
            <li key={index}>{item}</li>
          ))}
        </ul>
      );
  }
}
