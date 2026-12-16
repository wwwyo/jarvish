export function fileToolPermissions(readable: readonly string[]): Record<string, unknown> {
  return {
    blockReadsOutsideWorkingDirectories: true,
    blockWritesOutsideWorkingDirectories: true,
    ...(readable.length > 0 ? { blockReadsExemptPaths: [...new Set(readable.filter(Boolean))] } : {}),
  };
}
