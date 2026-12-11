type Node = { type: string; name?: string };
type Context = {
  filename: string;
  report(problem: { node: Node; messageId: string }): void;
};

const ONLY_HERE = /(?:^|[\\/])app[\\/]storage\.ts$/;

export default {
  meta: {
    type: 'problem',
    messages: { elsewhere: 'Keep and read through app/storage.ts, whose keys are a typed union.' },
  },
  create(context: Context) {
    if (ONLY_HERE.test(context.filename)) return {};
    return {
      Identifier(node: Node) {
        if (node.name === 'localStorage') context.report({ node, messageId: 'elsewhere' });
      },
    };
  },
};
