import { useState } from 'react';
import { useI18n, writeMoment } from '@/i18n';
import { Banner, ConfirmSheet, type BannerProps } from '@/ui';
import type { Closure } from './rules';
import type { MatchView, SyncView } from './useMatch';

const CLOSED: Record<Exclude<Closure, null>, string> = {
  role: 'mobile.closed.role',
  notPlayable: 'mobile.closed.notPlayable',
  abandoned: 'mobile.closed.abandoned',
  typed: 'mobile.closed.typed',
  finished: 'mobile.closed.finished',
};
const TROUBLE: Record<Exclude<SyncView['trouble'], null>, string> = {
  offline: 'mobile.sync.offline',
  unreachable: 'mobile.sync.unreachable',
  forbidden: 'mobile.match.forbidden',
  signedOut: 'mobile.sync.signedOut',
};

const HELD: Record<Exclude<SyncView['held'], null>, string> = {
  POSTPONED: 'mobile.sync.held.postponed',
  CANCELLED: 'mobile.sync.held.cancelled',
  ABANDONED: 'mobile.sync.held.abandoned',
};

export type Notice = BannerProps & { key: string };

/** What arrives by itself about this phone and its connection, most urgent first. */
export function useNotices(view: MatchView): Notice[] {
  const { t, locale } = useI18n();
  const { sync, broken, old, pack, reload } = view;
  const again = { label: t('mobile.tryAgain'), onPress: reload };
  /** When the server gave the match, by the phone's clock. */
  const receivedAt = Date.parse(pack.state.serverNow) - pack.serverAheadMs;
  const notices: (Notice | false | null)[] = [
    broken && {
      key: 'broken',
      tone: 'error',
      text: t('mobile.storageFailed'),
      action: again,
    },
    sync.takenOverBy !== null && {
      key: 'takenOver',
      tone: 'warning',
      text: t('mobile.sync.takenOver', { name: sync.takenOverBy || t('mobile.sync.someone') }),
    },
    sync.held && { key: 'held', tone: 'info', text: t(HELD[sync.held]) },
    sync.trouble && { key: 'trouble', tone: 'warning', text: t(TROUBLE[sync.trouble]) },
    old === 'forbidden' &&
      sync.trouble !== 'forbidden' && {
        key: 'old',
        tone: 'error',
        text: t('mobile.match.forbidden'),
      },
    old === 'offline' &&
      sync.trouble === null && {
        key: 'old',
        tone: 'warning',
        text: t('mobile.match.old', { time: writeMoment(locale, receivedAt) }),
        action: again,
      },
    sync.others > 0 && { key: 'others', tone: 'info', text: t('mobile.sync.others') },
  ];
  return notices.filter((notice) => !!notice);
}

/**
 * What the scorer should know about the match and this phone, most urgent first. `closed`:
 * also why the match takes less than everything. `others`: also that someone else has something
 * unsent.
 */
export function MatchNotices(props: { view: MatchView; closed?: boolean; others?: boolean }) {
  const { view, closed = true, others = true } = props;
  const notices = useNotices(view).filter(({ key }) => others || key !== 'others');
  const [asking, setAsking] = useState(false);
  const { takenOverBy } = view.sync;
  // When it worked, or the match was given back, the question does not come again by itself.
  if (asking && takenOverBy === null) setAsking(false);
  const banners = (which: Notice[]) => (
    <NoticeBanners notices={which} onTakeOver={() => setAsking(true)} />
  );
  return (
    <>
      {banners(notices.filter(({ key }) => key === 'broken'))}
      {closed && <ClosedNotice view={view} />}
      {banners(notices.filter(({ key }) => key !== 'broken'))}
      {asking && takenOverBy !== null && (
        <TakeOverSheet sync={view.sync} name={takenOverBy} onClose={() => setAsking(false)} />
      )}
    </>
  );
}

/** Notices in full, with what can be done about them. */
export function NoticeBanners(props: { notices: Notice[]; onTakeOver: () => void }) {
  const { t } = useI18n();
  const takeOver = { label: t('mobile.sync.takeOver'), onPress: props.onTakeOver };
  return props.notices.map(({ key, ...banner }) => (
    <Banner key={key} {...banner} action={key === 'takenOver' ? takeOver : banner.action} />
  ));
}

/** Why the match takes less than everything. */
export function ClosedNotice({ view: { closure } }: { view: MatchView }) {
  const { t } = useI18n();
  return closure && <Banner tone="warning" text={t(CLOSED[closure])} />;
}

/** That another user of this phone has something unsent: an action, or a sign-off. */
export function OthersNotice({ view }: { view: MatchView }) {
  const { t } = useI18n();
  return view.sync.others > 0 && <Banner tone="info" text={t('mobile.sync.others')} />;
}

/** Asks before this phone takes over. It is gone when that worked. */
export function TakeOverSheet(props: { sync: SyncView; name: string; onClose: () => void }) {
  const { sync, name, onClose } = props;
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const who = { name: name || t('mobile.sync.someone') };

  async function takeOver(): Promise<void> {
    setBusy(true);
    setFailed(false);
    await sync.takeOver();
    setBusy(false);
    setFailed(true);
  }
  return (
    <ConfirmSheet
      visible
      title={t('mobile.sync.takeOverTitle', who)}
      text={t('mobile.sync.takeOverText', who)}
      error={failed ? t('mobile.sync.takeOverFailed') : null}
      busy={busy}
      choices={[{ label: t('mobile.sync.takeOverYes'), busy, onPress: () => void takeOver() }]}
      cancelLabel={t('common.cancel')}
      onCancel={onClose}
    />
  );
}
