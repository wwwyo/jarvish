// Why Jarvis needs the owner (sign in, a limit, a stop, a blocked step), with the next step when there is one.
import { Button } from '@ui-sdk/react/button';
import type { NoticeKind } from '../wrapper/events.ts';
import { openLink } from './wrapper.ts';

const TITLES: Record<NoticeKind, string> = {
  'sign-in': 'サインインが必要です',
  'signed-in': 'サインインしました',
  limit: '利用上限です',
  'not-installed': 'Claude Code が見つかりません',
  stopped: '止まりました',
  failed: 'うまくいきませんでした',
  blocked: '安全確認で止まりました',
  permission: 'Mac の許可が必要です',
  warning: '読み込めないものがありました',
};

export function NoticeCard({ kind, message, url }: { kind: NoticeKind; message: string; url?: string }) {
  return (
    <section className={`notice notice-${kind}`}>
      <p className="notice-title">{TITLES[kind]}</p>
      <p>{message}</p>
      {url ? (
        <Button type="button" onClick={() => openLink(url)}>
          ブラウザで開く
        </Button>
      ) : null}
    </section>
  );
}
