import { describe, expect, it } from 'vitest';

import { fileToolPermissions } from '../../wrapper/claude-code/file-tools.ts';

describe("the file tools of Jarvis's Claude Code", () => {
  it('read and write only the work folder, and read the folders it is given once each', () => {
    expect(fileToolPermissions([])).toEqual({
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
    });
    expect(fileToolPermissions(['/r', '/r', '/log'])).toMatchObject({ blockReadsExemptPaths: ['/r', '/log'] });
  });
});
