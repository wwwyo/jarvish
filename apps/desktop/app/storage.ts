import { STORAGE_KEYS, type StorageKey } from '@navie/shared/storage-keys.ts';

export type { StorageKey };

export type KeptStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function browserStorage(): KeptStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function stored(
  key: StorageKey,
  storage: Pick<Storage, 'getItem'> | undefined = browserStorage(),
): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

export function store(
  key: StorageKey,
  value: string | null,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = browserStorage(),
): boolean {
  try {
    if (!storage) return false;
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function isStorageKey(key: string): key is StorageKey {
  return STORAGE_KEYS.some((each) => each === key);
}

export function onStored(keys: readonly StorageKey[], listener: () => void): () => void {
  const follow = (event: StorageEvent) => {
    if (event.key === null || (isStorageKey(event.key) && keys.includes(event.key))) listener();
  };
  window.addEventListener('storage', follow);
  return () => window.removeEventListener('storage', follow);
}
