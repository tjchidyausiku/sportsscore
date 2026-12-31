import { localParts } from '@ss/core';
import type { SignOff } from '@ss/sdk';
import { useI18n, writeDate } from '@/i18n';
import { ListRow } from '@/ui';
import { SIDES } from './rules';
import { Fact, Section } from './Section';
import { signatureOf } from './signing';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** Who signed the match, and when. For the staff of the match: a captain may be a child. */
export function Signatures({ view, words }: { view: MatchView; words: Words }) {
  const { match, mine, pack } = view;
  const { t, locale } = useI18n();
  if (match.status !== 'COMPLETED') return null;

  const waits = (role: SignOff['role']) =>
    mine.some((op) => op.kind === 'signOff' && op.role === role);
  const signature = ({ role, name, signedAt, reason }: SignOff) => {
    const { date, time } = localParts(new Date(signedAt), pack.timezone);
    const facts = [
      name || t('mobile.review.noName'),
      `${writeDate(locale, date)}, ${time}`,
      waits(role) && t('mobile.timeline.unsent'),
    ];
    const told = facts.filter(Boolean).join(' · ');
    const subtitle = reason === null ? told : `${told}\n${t('mobile.review.reason', { reason })}`;
    return <Fact key={role} title={words.role(role)} subtitle={subtitle} />;
  };

  if (!match.twoTeam) {
    return (
      <Section title={t('mobile.signOff.list')} none={t('mobile.signOff.none')}>
        {match.signOffs.map(signature)}
      </Section>
    );
  }
  const league = match.signOffs.find(({ role }) => role === 'LEAGUE');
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
    </Section>
  );
}
