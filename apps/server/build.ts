declare const MEOW_BUILD: string | undefined;

export const BUILD: string | null = typeof MEOW_BUILD === 'string' && MEOW_BUILD !== '' ? MEOW_BUILD : null;

export function isBuildOf(build: string, commit: string): boolean {
  const hash = build.replace(/-dirty$/, '');
  return hash.length >= 7 && commit.length >= 7 && (hash.startsWith(commit) || commit.startsWith(hash));
}
