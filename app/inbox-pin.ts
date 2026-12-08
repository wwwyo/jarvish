const PINNED_KEY = 'jarvis-inbox-pinned';

export type InboxClose = 'asked' | 'elsewhere' | 'answered' | 'emptied';

const HELD_BY_PIN: Record<InboxClose, boolean> = {
  asked: false,
  elsewhere: true,
  answered: true,
  emptied: true,
};

export function closes(why: InboxClose, pinned: boolean): boolean {
  return !(pinned && HELD_BY_PIN[why]);
}

export function readPinned(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): boolean {
  try {
    return storage?.getItem(PINNED_KEY) === 'yes';
  } catch {
    return false;
  }
}

export function keepPinned(
  pinned: boolean,
  storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = globalThis.localStorage,
): boolean {
  try {
    if (!storage) return false;
    if (pinned) storage.setItem(PINNED_KEY, 'yes');
    else storage.removeItem(PINNED_KEY);
    return true;
  } catch {
    return false;
  }
}
