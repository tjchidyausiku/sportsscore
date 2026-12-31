import { isStandIn, localParts } from '@ss/core';
import { refereeSigned } from '@ss/i18n';
import type { SignOff } from '@ss/sdk';
import { useI18n, writeDate } from '@/i18n';
import { ListRow, Text } from '@/ui';
import { SIDES } from './rules';
import { Fact, Section } from './Section';
import { refereeOf, signatureOf } from './signing';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/**
 * Who signed the match, when, and on whose phone the referee did. For the staff of the match: a
 * captain may be a child.
 */
export function Signatures({ view, words }: { view: MatchView; words: Words }) {
  const { match, mine, pack } = view;
  const { t, locale } = useI18n();
  if (match.status !== 'COMPLETED') return null;

  const waits = (role: SignOff['role']) =>
    mine.some((op) => op.kind === 'signOff' && op.role === role);
  const signature = (signOff: SignOff) => {
    const { role, name, signedAt, reason, side, appointedName } = signOff;
    // The other team sees on whose phone it was before it signs.
    const isShared = match.twoTeam && role === 'REFEREE';
    const { date, time } = localParts(new Date(signedAt), pack.timezone);
    const facts = [
      !isShared && (name || t('mobile.review.noName')),
      `${writeDate(locale, date)}, ${time}`,
      waits(role) && t('mobile.timeline.unsent'),
    ];
    const told = facts.filter(Boolean).join(' · ');
    const subtitle = reason === null ? told : `${told}\n${t('mobile.review.reason', { reason })}`;
    const title = isShared
      ? refereeSigned(t, { name, team: side && words.team(side) })
      : words.role(role);
    const note = isStandIn(signOff) && (
      <Text>{t('officials.signed.appointed', { name: appointedName ?? '' })}</Text>
    );
    return <Fact key={role} title={title} subtitle={subtitle} note={note} />;
  };

  if (!match.twoTeam) {
    return (
      <Section title={t('mobile.signOff.list')} none={t('mobile.signOff.none')}>
        {match.signOffs.map(signature)}
      </Section>
    );
  }
  const league = match.signOffs.find(({ role }) => role === 'LEAGUE');
  const referee = refereeOf(match);
  return (
    <Section title={t('mobile.review.signatures')}>
      {SIDES.map((side) => {
        const signed = signatureOf(match, side);
        if (signed) return signature(signed);
        return (
          <ListRow key={side} title={t('mobile.review.notSigned', { team: words.team(side) })} />
        );
      })}
      {league && signature(league)}
      {referee && signature(referee)}
      {!referee && !league && pack.state.refereeMustSign && (
        <ListRow title={t('officials.signed.missing')} />
      )}
    </Section>
  );
}
