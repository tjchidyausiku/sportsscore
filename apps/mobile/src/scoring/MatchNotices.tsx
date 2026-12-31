import type { Translator } from '@ss/i18n';
import { actsForAll } from '@ss/scoring';
import { useState } from 'react';
import { useI18n, writeMoment } from '@/i18n';
import { Banner, ConfirmSheet, type BannerProps } from '@/ui';
import { isSettled, SIDES, type Closure, type Side } from './rules';
import { holderOf, mayTake } from './seating';
import { TakeSheet } from './TakeSheet';
import type { MatchView, SyncView } from './useMatch';

const CLOSED: Record<Exclude<Closure, null>, string> = {
  role: 'mobile.closed.role',
  settled: 'mobile.closed.settled',
  notPlayable: 'mobile.closed.notPlayable',
  abandoned: 'mobile.closed.abandoned',
  typed: 'mobile.closed.typed',
  finished: 'mobile.closed.finished',
};
const TROUBLE: Record<Exclude<SyncView['trouble'], null>, string> = {
  offline: 'mobile.sync.offline',
  unreachable: 'mobile.sync.unreachable',
  signedOut: 'mobile.sync.signedOut',
};

const HELD: Record<Exclude<SyncView['held'], null>, string> = {
  POSTPONED: 'mobile.sync.held.postponed',
  CANCELLED: 'mobile.sync.held.cancelled',
  ABANDONED: 'mobile.sync.held.abandoned',
};

/** What a notice can ask, once its button is pressed. `what` null: all of the match. */
export type Question =
  { kind: 'take'; side: Side } | { kind: 'delete'; what: Side | 'signOffs' | null };

export type Notice = BannerProps & { key: string; asks?: Question[] };

/** That entries on this phone do not count, and how many. */
const entriesKey = (count: number) =>
  count === 1 ? 'mobile.part.entries.one' : 'mobile.part.entries.many';

/**
 * The league has confirmed the result. Then nobody of a team gets a side back, and what waits
 * here does not count either way.
 */
const isClosed = ({ match, pack }: MatchView): boolean => isSettled(match, actsForAll(pack));

/** What arrives by itself about this phone and its connection, most urgent first. */
export function useNotices(view: MatchView): Notice[] {
  const { t, locale } = useI18n();
  const { sync, broken, old, pack, seat, mine, match, reload } = view;
  const again = { label: t('mobile.tryAgain'), onPress: reload };
  /** When the server gave the match, by the phone's clock. */
  const receivedAt = Date.parse(pack.state.serverNow) - pack.serverAheadMs;

  function aboutSide(side: Side): Notice | null {
    const team = pack.fixture[side].name;
    const count = seat.strandedOf(side);
    const entries = count > 0 && t(entriesKey(count), { count });
    const holder = holderOf(pack, seat.deviceId, side);
    const remove: Question[] = count > 0 ? [{ kind: 'delete', what: side }] : [];
    const isMissed =
      seat.chosen && match.status !== 'COMPLETED' && (seat.sides ?? []).includes(side);
    if (holder !== null && (count > 0 || isMissed)) {
      const name = holder || t('mobile.sync.someone');
      return {
        key: `side ${side}`,
        tone: 'warning',
        text: [t('mobile.part.taken', { name, team }), entries].filter(Boolean).join(' '),
        asks: mayTake(pack, side) && !isClosed(view) ? [{ kind: 'take', side }, ...remove] : remove,
      };
    }
    if (count === 0) return null;
    return {
      key: `side ${side}`,
      tone: 'warning',
      text: pack.byCode
        ? [t('mobile.code.ended'), entries, t('mobile.code.kept')].join(' ')
        : [t('mobile.part.removed', { team }), entries, t('mobile.part.askAdmin')].join(' '),
      asks: remove,
    };
  }
  function aboutSignOffs(): Notice | null {
    const count = seat.strandedOf('signOffs');
    if (count === 0) return null;
    return {
      key: 'signOffs',
      tone: 'warning',
      text: [
        t(count === 1 ? 'mobile.signOff.lost.one' : 'mobile.signOff.lost.many', { count }),
        t('mobile.signOff.notYou'),
      ].join(' '),
      asks: [{ kind: 'delete', what: 'signOffs' }],
    };
  }
  const denied: Notice =
    mine.length === 0
      ? {
          key: 'old',
          tone: 'error',
          text: t(pack.byCode ? 'mobile.code.ended' : 'mobile.match.forbidden'),
        }
      : {
          key: 'old',
          tone: 'error',
          text: [
            t(pack.byCode ? 'mobile.code.ended' : 'mobile.part.denied'),
            t(entriesKey(mine.length), { count: mine.length }),
            t(pack.byCode ? 'mobile.code.kept' : 'mobile.part.askAdmin'),
          ].join(' '),
          asks: [{ kind: 'delete', what: null }],
        };

  const notices: (Notice | false | null)[] = [
    broken && {
      key: 'broken',
      tone: 'error',
      text: t('mobile.storageFailed'),
      action: again,
    },
    ...(seat.denied ? [denied] : [...SIDES.map(aboutSide), aboutSignOffs()]),
    seat.clockLost && {
      key: 'clockLost',
      tone: 'warning',
      text: t('mobile.part.clockLost', { name: seat.clockHolder || t('mobile.sync.someone') }),
      action: { label: t('mobile.part.ok'), onPress: view.clockLostSeen },
    },
    seat.alone && { key: 'alone', tone: 'info', text: t('mobile.clock.alone') },
    sync.held && { key: 'held', tone: 'info', text: t(HELD[sync.held]) },
    sync.trouble && { key: 'trouble', tone: 'warning', text: t(TROUBLE[sync.trouble]) },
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
  const [asking, setAsking] = useState<Question | null>(null);
  // When it worked, or the match was given back, the question does not come again by itself.
  if (asking && !isOpen(asking, view)) setAsking(null);
  const banners = (which: Notice[]) => <NoticeBanners notices={which} onAsk={setAsking} />;
  return (
    <>
      {banners(notices.filter(({ key }) => key === 'broken'))}
      {closed && <ClosedNotice view={view} />}
      {banners(notices.filter(({ key }) => key !== 'broken'))}
      {asking && <NoticeQuestion view={view} question={asking} onClose={() => setAsking(null)} />}
    </>
  );
}

/** Notices in full, with what can be done about them. */
export function NoticeBanners(props: { notices: Notice[]; onAsk: (what: Question) => void }) {
  const { t } = useI18n();
  return props.notices.map(({ key, asks, ...banner }) => (
    <Banner
      key={key}
      {...banner}
      actions={asks?.map((what) => ({
        label: t(what.kind === 'take' ? 'mobile.part.takeBack' : 'mobile.part.delete'),
        onPress: () => props.onAsk(what),
      }))}
    />
  ));
}

type Deleted = Extract<Question, { kind: 'delete' }>['what'];

const countOf = ({ seat, mine }: MatchView, what: Deleted): number =>
  what === null ? mine.length : seat.strandedOf(what);

/** The question before it is deleted: its title, and what is lost. */
function askDelete(t: Translator, { pack }: MatchView, what: Deleted, count: number) {
  if (what === 'signOffs') {
    const title =
      count === 1 ? 'mobile.signOff.deleteTitle.one' : 'mobile.signOff.deleteTitle.many';
    return { title: t(title, { count }), text: t('mobile.signOff.deleteText') };
  }
  const title = count === 1 ? 'mobile.part.deleteTitle.one' : 'mobile.part.deleteTitle.many';
  const text =
    what === null
      ? t('mobile.part.deleteAllText')
      : t('mobile.part.deleteText', { team: pack.fixture[what].name });
  return { title: t(title, { count }), text };
}

/** Whether there still is something to ask. */
export const isOpen = (question: Question, view: MatchView): boolean =>
  question.kind === 'take'
    ? !isClosed(view) && holderOf(view.pack, view.seat.deviceId, question.side) !== null
    : countOf(view, question.what) > 0;

/** Asks before this phone takes a side back, or deletes what does not count. */
export function NoticeQuestion(props: {
  view: MatchView;
  question: Question;
  onClose: () => void;
}) {
  const { view, question, onClose } = props;
  const { t } = useI18n();
  const [failed, setFailed] = useState(false);
  if (question.kind === 'take') {
    const sides = SIDES.filter((s) => s === question.side || view.seat.sides?.includes(s));
    return <TakeSheet view={view} sides={sides} onDone={onClose} onClose={onClose} />;
  }
  const { what } = question;
  return (
    <ConfirmSheet
      visible
      {...askDelete(t, view, what, countOf(view, what))}
      error={failed ? t('mobile.storageFailed') : null}
      choices={[
        {
          label: t('mobile.part.deleteYes'),
          kind: 'danger',
          onPress: () =>
            void view.discard(what).then((gone) => (gone ? onClose() : setFailed(true))),
        },
      ]}
      cancelLabel={t('common.cancel')}
      onCancel={onClose}
    />
  );
}

/** Why the match takes less than everything, as a key; null when another notice says it better. */
export function closedText({ closure, seat, pack }: MatchView): string | null {
  // No admin can link a stand-in: their code has ended.
  if (closure === null || seat.denied || (closure === 'role' && pack.byCode)) return null;
  return CLOSED[closure];
}

/** Why the match takes less than everything. */
export function ClosedNotice({ view }: { view: MatchView }) {
  const { t } = useI18n();
  const text = closedText(view);
  return text && <Banner tone="warning" text={t(text)} />;
}

/** That another user of this phone has something unsent: an action, or a sign-off. */
export function OthersNotice({ view }: { view: MatchView }) {
  const { t } = useI18n();
  return view.sync.others > 0 && <Banner tone="info" text={t('mobile.sync.others')} />;
}
