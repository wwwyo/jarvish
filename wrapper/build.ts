// The commit Jarvis was built from, so the owner and Jarvis can tell which build runs: `bun run sidecars` puts it in
// (--define JARVIS_BUILD, the checkout's commit, with -dirty when tracked files had changes). Null when the wrapper
// runs straight from a checkout (`bun run wrapper`), which is no build.
declare const JARVIS_BUILD: string | undefined;

export const BUILD: string | null = typeof JARVIS_BUILD === 'string' && JARVIS_BUILD !== '' ? JARVIS_BUILD : null;

/** Whether a build is the given commit (a full or short hash), dirty or not. */
export function isBuildOf(build: string, commit: string): boolean {
  const hash = build.replace(/-dirty$/, '');
  return hash.length >= 7 && commit.length >= 7 && (hash.startsWith(commit) || commit.startsWith(hash));
}
