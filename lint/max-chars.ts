type Node = { type: string; value?: string; children?: Node[] };
type Context = {
  report(problem: {
    loc: { line: number; column: number };
    messageId: string;
    data: { count: string; limit: string };
  }): void;
};

const LIMIT = 2000;
const URLS = /https?:\/\/[^\s)>\]\u0080-\uffff]+/g;
const HALF_WIDTH = /[!-\u024f\uff61-\uff9f]/g;

function chars(text: string): number {
  const prose = text.replace(URLS, '').replace(/\s/g, '');
  return [...prose].length - (prose.match(HALF_WIDTH)?.length ?? 0) / 2;
}

function textOf({ type, value, children = [] }: Node): string {
  if (type === 'text' || type === 'inlineCode') return value ?? '';
  if (type === 'break') return '\n';
  return children.map(textOf).join('');
}

export default {
  meta: {
    type: 'suggestion' as const,
    messages: {
      over: '{{count}} characters (at most {{limit}}). Cut what is repeated, obvious or said elsewhere, and link to it.',
    },
  },
  create(context: Context) {
    let total = 0;
    const add = (node: Node) => {
      total += chars(textOf(node));
    };
    return {
      paragraph: add,
      heading: add,
      tableCell: add,
      'root:exit'() {
        const count = Math.ceil(total);
        if (count <= LIMIT) return;
        context.report({
          loc: { line: 1, column: 1 },
          messageId: 'over',
          data: { count: `${count}`, limit: `${LIMIT}` },
        });
      },
    };
  },
};
