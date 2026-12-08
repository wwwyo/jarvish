import { describe, expect, it } from 'vitest';

import { appFolders, appRoots, appsFromSpotlight, appsInFolders } from '../../../wrapper/control/apps.ts';

describe('the installed apps', () => {
  it('reads names and shown names from Spotlight, keeping only the app folders and Finder', () => {
    const output = [
      '/System/Applications/Calendar.app   kMDItemDisplayName = カレンダー',
      '/Applications/Slack.app   kMDItemDisplayName = Slack.app',
      '/Applications/Xcode.app/Contents/Applications/Simulator.app   kMDItemDisplayName = Simulator',
      '/Users/owner/Applications/.cache/Tool.app   kMDItemDisplayName = Tool',
      '/Applications/Adobe Photoshop 2026/Adobe Photoshop 2026.app   kMDItemDisplayName = Adobe Photoshop 2026',
      '/System/Library/CoreServices/Finder.app   kMDItemDisplayName = Finder',
      '/System/Library/CoreServices/Dock.app   kMDItemDisplayName = Dock',
      '/System/Library/Input Methods/50onPaletteServer.app   kMDItemDisplayName = 50onPaletteServer',
      '/Applications/Odd.app   kMDItemDisplayName = (null)',
      '/Applications/Slack.app   kMDItemDisplayName = Slack',
      '',
    ].join('\n');
    expect(appsFromSpotlight(output, appRoots('/Users/owner'))).toEqual([
      { name: 'Adobe Photoshop 2026' },
      { name: 'Calendar', shown: 'カレンダー' },
      { name: 'Finder' },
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
