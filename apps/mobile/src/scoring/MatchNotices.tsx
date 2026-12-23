import { useRef, useState } from 'react';
import { useI18n, writeMoment } from '@/i18n';
import { Banner, ConfirmSheet } from '@/ui';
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

/**
 * What the scorer should know about the match and this phone, most urgent first. `closed`:
 * also why the match takes less than everything. `others`: also that someone else has something
 * unsent.
 */
export function MatchNotices(props: { view: MatchView; closed?: boolean; others?: boolean }) {
  const { view, closed = true, others = true } = props;
  const { t, locale } = useI18n();
  const { sync, closure, broken, old, pack, reload } = view;
  const again = { label: t('mobile.tryAgain'), onPress: reload };
  /** When the server gave the match, by the phone's clock. */
  const receivedAt = Date.parse(pack.state.serverNow) - pack.serverAheadMs;
  return (
    <>
      {broken && <Banner tone="error" text={t('mobile.storageFailed')} action={again} />}
      {closed && closure && <Banner tone="warning" text={t(CLOSED[closure])} />}
      {sync.takenOverBy !== null && <TakenOver sync={sync} name={sync.takenOverBy} />}
      {sync.trouble && <Banner tone="warning" text={t(TROUBLE[sync.trouble])} />}
      {old === 'forbidden' && sync.trouble !== 'forbidden' && (
        <Banner tone="error" text={t('mobile.match.forbidden')} />
      )}
      {old === 'offline' && sync.trouble === null && (
        <Banner
          tone="warning"
          text={t('mobile.match.old', { time: writeMoment(locale, receivedAt) })}
          action={again}
        />
      )}
      {others && <OthersNotice view={view} />}
    </>
  );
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
