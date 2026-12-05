import { showSettings } from './wrapper.ts';

const KEY = 'jarvis.settings-section';

export async function openSettingsAt(section: string): Promise<void> {
  try {
    localStorage.setItem(KEY, section);
  } catch {
    // The window opens on the section it was on.
  }
  await showSettings().catch(() => undefined);
}

export function takeAskedSection(): string | null {
  try {
    const asked = localStorage.getItem(KEY);
    if (asked !== null) localStorage.removeItem(KEY);
    return asked;
  } catch {
    return null;
  }
}
