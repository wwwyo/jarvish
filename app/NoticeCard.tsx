// Why Jarvis needs the owner (sign in, a limit, a stop, a blocked step), with the next step when there is one.
import { Button } from '@ui-sdk/react/button';
import {
  AlertTriangle,
  CircleCheck,
  CircleSlash,
  Gauge,
  KeyRound,
  type LucideIcon,
  OctagonX,
  PackageX,
  RefreshCw,
  ShieldAlert,
  ShieldX,
  SquareArrowOutUpRight,
} from 'lucide-react';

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
  restarted: 'noticeRestarted',
};

const ICONS: Record<NoticeKind, LucideIcon> = {
  'sign-in': KeyRound,
  'signed-in': CircleCheck,
  limit: Gauge,
  'not-installed': PackageX,
  stopped: CircleSlash,
  failed: OctagonX,
  blocked: ShieldX,
  permission: ShieldAlert,
  warning: AlertTriangle,
  restarted: RefreshCw,
};

export function NoticeCard({ kind, message, url }: { kind: NoticeKind; message: string; url?: string }) {
  const t = useMessages();
  const Icon = ICONS[kind];
  return (
    <section className={`notice notice-${kind}`}>
      <p className="notice-title with-icon">
        <Icon size={14} aria-hidden />
        {t[TITLES[kind]] as string}
      </p>
      <p>{message}</p>
      {url ? (
        <Button type="button" className="with-icon" onClick={() => openLink(url)}>
          <SquareArrowOutUpRight size={14} aria-hidden />
          {t.openInBrowser}
        </Button>
      ) : null}
    </section>
  );
}
