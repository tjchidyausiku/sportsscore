import { useRef, useState } from 'react';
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

type Notice = BannerProps & { key: string };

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
  const show = ({ key, ...banner }: Notice) =>
    key === 'takenOver' ? (
      <TakenOver key={key} sync={view.sync} name={view.sync.takenOverBy ?? ''} />
    ) : (
      <Banner key={key} {...banner} />
    );
  return (
    <>
      {notices.filter(({ key }) => key === 'broken').map(show)}
      {closed && <ClosedNotice view={view} />}
      {notices.filter(({ key }) => key !== 'broken').map(show)}
    </>
  );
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

function TakenOver({ sync, name }: { sync: SyncView; name: string }) {
  const { t } = useI18n();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const cancelled = useRef(false);
  const who = { name: name || t('mobile.sync.someone') };

  async function takeOver(): Promise<void> {
    cancelled.current = false;
    setBusy(true);
    setFailed(false);
    await sync.takeOver();
    // When it worked, this banner is gone with its question.
    setBusy(false);
    if (!cancelled.current) setFailed(true);
  }
  return (
    <>
      <Banner
        tone="warning"
        text={t('mobile.sync.takenOver', who)}
        action={{ label: t('mobile.sync.takeOver'), onPress: () => setAsking(true) }}
      />
      <ConfirmSheet
        visible={asking}
        title={t('mobile.sync.takeOverTitle', who)}
        text={t('mobile.sync.takeOverText', who)}
        error={failed ? t('mobile.sync.takeOverFailed') : null}
        busy={busy}
        choices={[{ label: t('mobile.sync.takeOverYes'), busy, onPress: () => void takeOver() }]}
        cancelLabel={t('common.cancel')}
        onCancel={() => {
          cancelled.current = true;
          setAsking(false);
          setFailed(false);
        }}
      />
    </>
  );
}
