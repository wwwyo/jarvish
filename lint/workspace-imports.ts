import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

type Specifier = { importKind?: string; exportKind?: string };
type Source = { value: unknown };
type Node = {
  type: string;
  source?: Source | null;
  importKind?: string;
  exportKind?: string;
  specifiers?: Specifier[];
};
type Context = {
  filename: string;
  report(problem: { node: Node; messageId: string }): void;
};

const ROOT = dirname(import.meta.dirname);
const WORKSPACE = /^(?:apps|packages)\/[^/]+(?=\/)/;

const packageWorkspaces = new Map<string, string>(
  (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { workspaces: string[] }).workspaces.map(
    (workspace) => [
      (JSON.parse(readFileSync(join(ROOT, workspace, 'package.json'), 'utf8')) as { name: string }).name,
      workspace,
    ],
  ),
);

function workspaceOf(path: string): string | undefined {
  return WORKSPACE.exec(relative(ROOT, path).split(sep).join('/'))?.[0];
}

function importedWorkspace(filename: string, specifier: string): string | undefined {
  if (specifier.startsWith('.')) return workspaceOf(resolve(dirname(filename), specifier));
  const name = specifier.split('/').slice(0, 2).join('/');
  return packageWorkspaces.get(name);
}

function typeOnly(node: Node): boolean {
  if (node.importKind === 'type' || node.exportKind === 'type') return true;
  const specifiers = node.specifiers ?? [];
  return (
    specifiers.length > 0 &&
    specifiers.every((specifier) => specifier.importKind === 'type' || specifier.exportKind === 'type')
  );
}

export default {
  meta: {
    type: 'problem',
    messages: {
      packageUsesApp: 'A package stands on its own: apps use packages, never the other way.',
      appUsesApp: 'Apps meet only at run time; move what both need into packages/ (types alone may cross).',
    },
  },
  create(context: Context) {
    const from = workspaceOf(context.filename);
    if (from === undefined) return {};
    const inPackage = from.startsWith('packages/');

    function check(node: Node) {
      const specifier = node.source?.value;
      if (typeof specifier !== 'string') return;
      const to = importedWorkspace(context.filename, specifier);
      if (to === undefined || to === from || !to.startsWith('apps/')) return;
      if (inPackage) context.report({ node, messageId: 'packageUsesApp' });
      else if (!typeOnly(node)) context.report({ node, messageId: 'appUsesApp' });
    }

    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check,
    };
  },
};
