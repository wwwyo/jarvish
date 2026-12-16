import { store, stored } from './storage.ts';
import { showSettings } from './wrapper.ts';

export async function openSettingsAt(section: string): Promise<void> {
  store('jarvis.settings-section', section);
  await showSettings().catch(() => undefined);
}

export function takeAskedSection(): string | null {
  const asked = stored('jarvis.settings-section');
  if (asked !== null) store('jarvis.settings-section', null);
  return asked;
}
