// Why Jarvis needs the owner (sign in, a limit, a stop, a blocked step), with the next step when there is one.
import { Button } from '@ui-sdk/react/button';
import type { NoticeKind } from '../wrapper/events.ts';
import { type Messages, useMessages } from './i18n/index.ts';
import { openLink } from './wrapper.ts';

const TITLES: Record<NoticeKind, keyof Messages> = {
  'sign-in': 'noticeSignIn',
  'signed-in': 'noticeSignedIn',
  limit: 'noticeLimit',
  'not-installed': 'noticeNotInstalled',
  stopped: 'noticeStopped',
  failed: 'noticeFailed',
  blocked: 'noticeBlocked',
  permission: 'noticePermission',
  warning: 'noticeWarning',
};

export function NoticeCard({ kind, message, url }: { kind: NoticeKind; message: string; url?: string }) {
  const t = useMessages();
  return (
    <section className={`notice notice-${kind}`}>
      <p className="notice-title">{t[TITLES[kind]] as string}</p>
      <p>{message}</p>
      {url ? (
        <Button type="button" onClick={() => openLink(url)}>
          {t.openInBrowser}
        </Button>
      ) : null}
    </section>
  );
}
