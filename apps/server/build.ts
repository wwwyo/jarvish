declare const NAVIE_BUILD: string | undefined;

export const BUILD: string | null = typeof NAVIE_BUILD === 'string' && NAVIE_BUILD !== '' ? NAVIE_BUILD : null;

export function isBuildOf(build: string, commit: string): boolean {
  const hash = build.replace(/-dirty$/, '');
  return hash.length >= 7 && commit.length >= 7 && (hash.startsWith(commit) || commit.startsWith(hash));
}
