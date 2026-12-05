type Comment = { value: string };
type Context = {
  sourceCode: { getAllComments(): Comment[] };
  report(problem: { node: Comment; messageId: string }): void;
};

const directive =
  /^\s*(?:oxlint-(?:disable|enable)|eslint-(?:disable|enable)|@ts-(?:expect-error|ignore|nocheck|check)\b|\/ <reference )/;

export default {
  meta: { name: 'jarvish' },
  rules: {
    'no-comments': {
      meta: { type: 'suggestion', messages: { comment: 'Say it in code: a name, a type, a test or a lint rule.' } },
      create(context: Context) {
        return {
          Program() {
            for (const comment of context.sourceCode.getAllComments()) {
              if (!directive.test(comment.value)) context.report({ node: comment, messageId: 'comment' });
            }
          },
        };
      },
    },
  },
};
