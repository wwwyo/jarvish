import { Button } from '@ui-sdk/react/button';
import { Meter, MeterIndicator, MeterLabel, MeterTrack, MeterValue } from '@ui-sdk/react/meter';

import { type UiBlock, uiBlockSchema } from '../src/ui/blocks.ts';
import type { Work } from '../src/work.ts';
import { useMessages } from './i18n/index.ts';

interface BlockProps {
  onChoose: (text: string) => void;
  works: ReadonlyMap<string, Work>;
}

export function Blocks({ blocks, ...props }: BlockProps & { blocks: UiBlock[] }) {
  return (
    <div className="blocks">
      {blocks.map((block, index) => {
        if (!uiBlockSchema.safeParse(block).success) return null;
        return <Block key={index} block={block} {...props} />;
      })}
    </div>
  );
}

function Block({ block, onChoose, works }: BlockProps & { block: UiBlock }) {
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
    case 'work':
      return <WorkBoard works={shownWorks(works, block.id)} />;
  }
}

export function shownWorks(works: ReadonlyMap<string, Work>, id: string | undefined): Work[] {
  if (id !== undefined) {
    const one = works.get(id);
    return one ? [one] : [];
  }
  return [...works.values()].reverse();
}

function WorkBoard({ works }: { works: Work[] }) {
  const t = useMessages();
  if (works.length === 0) return <p className="work-empty">{t.workEmpty}</p>;
  return (
    <ul className="work-board">
      {works.map((work) => (
        <li key={work.id} className="work-row" data-state={work.state}>
          <span className="work-title">{work.title}</span>
          <span className="work-state">
            {t.workState(work.state)} · {t.workSteps(work.steps, work.total)}
          </span>
          {work.state === 'running' && work.lastStep ? <span className="work-step">{work.lastStep}</span> : null}
        </li>
      ))}
    </ul>
  );
}
