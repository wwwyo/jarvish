// Opening the settings window at one of its sections from another window (the first-run steps send the owner to
// the voice section). The windows share the app's own storage, so the wish is left there and the settings window,
// which is already made and only hidden, follows it when the storage changes or when it is next shown.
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

/** The section another window asked for, taken once (it is cleared), or null. */
export function takeAskedSection(): string | null {
  try {
    const asked = localStorage.getItem(KEY);
    if (asked !== null) localStorage.removeItem(KEY);
    return asked;
  } catch {
    return null;
  }
}
