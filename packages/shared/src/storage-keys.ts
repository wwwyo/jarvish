export const STORAGE_KEYS = [
  'jarvis.language',
  'jarvis.assistant-name',
  'jarvis.setting-changed',
  'jarvis.settings-section',
  'jarvis.restart-asked',
  'jarvis-dictation',
  'jarvis-inbox-pinned',
  'jarvis-muted',
] as const;

export type StorageKey = (typeof STORAGE_KEYS)[number];
