import { describe, expect, it } from 'vitest';

import { appFolders, appsFromSpotlight, appsInFolders } from '../../../wrapper/control/apps.ts';

describe('the installed apps', () => {
  it('reads names and shown names from Spotlight, leaving out apps inside apps and hidden ones', () => {
    const output = [
      '/System/Applications/Calendar.app   kMDItemDisplayName = カレンダー',
      '/Applications/Slack.app   kMDItemDisplayName = Slack.app',
      '/Applications/Xcode.app/Contents/Applications/Simulator.app   kMDItemDisplayName = Simulator',
      '/Users/owner/.cache/Tool.app   kMDItemDisplayName = Tool',
      '/Applications/Odd.app   kMDItemDisplayName = (null)',
      '/Applications/Slack.app   kMDItemDisplayName = Slack',
      '',
    ].join('\n');
    expect(appsFromSpotlight(output)).toEqual([
      { name: 'Calendar', shown: 'カレンダー' },
      { name: 'Odd' },
      { name: 'Slack' },
    ]);
  });

  it('falls back to the app folders, skipping ones that cannot be read', () => {
    const list = (folder: string): string[] => {
      if (folder === '/Applications') return ['Slack.app', '.Hidden.app', 'notes.txt'];
      if (folder === '/System/Applications') return ['Calendar.app', 'Slack.app'];
      throw new Error('missing');
    };
    expect(appsInFolders(appFolders('/Users/owner'), list)).toEqual([{ name: 'Calendar' }, { name: 'Slack' }]);
    expect(appFolders('/Users/owner')).toContain('/Users/owner/Applications');
  });
});
