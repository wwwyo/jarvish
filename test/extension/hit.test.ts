import { describe, expect, it } from 'vitest';

import { hitsTarget, type HitView } from '../../extension/hit.ts';

interface Node {
  name: string;
  parent: Node | null;
  control?: boolean;
}

const view: HitView<Node> = { parent: (node) => node.parent, control: (node) => node.control === true };

function node(name: string, parent: Node | null, control = false): Node {
  return { name, parent, control };
}

describe('hitsTarget', () => {
  const body = node('body', null);
  const label = node('label', body);
  const text = node('span', label);
  const link = node('a', label, true);
  const linkText = node('b', link);
  const input = node('input', label, true);
  const banner = node('div', body);

  it('takes the target and what is inside it', () => {
    expect(hitsTarget(view, input, input, [label])).toBe(true);
    const button = node('button', body, true);
    expect(hitsTarget(view, node('svg', button), button, [])).toBe(true);
  });

  it("takes the target's label and its plain text, which press the target too", () => {
    expect(hitsTarget(view, label, input, [label])).toBe(true);
    expect(hitsTarget(view, text, input, [label])).toBe(true);
  });

  it('refuses a link or another control inside the label, which would be pressed instead', () => {
    expect(hitsTarget(view, link, input, [label])).toBe(false);
    expect(hitsTarget(view, linkText, input, [label])).toBe(false);
  });

  it('refuses whatever covers the target from outside', () => {
    expect(hitsTarget(view, banner, input, [label])).toBe(false);
    expect(hitsTarget(view, null, input, [label])).toBe(false);
  });
});
