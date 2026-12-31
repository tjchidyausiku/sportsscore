import { useI18n } from '@/i18n';
import { Text } from '@/ui';
import type { Side } from './rules';
import { isToSign, signatureOf, whyNotSign } from './signing';
import { SignStep } from './SignStep';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** The button to sign for each team that the person is linked to. */
export function SignTeams({ view, words }: { view: MatchView; words: Words }) {
  const { t } = useI18n();
  const { teamSides } = view.pack;
  if (!isToSign(view)) return null;
  if (teamSides.length === 0) return <Text muted>{t('mobile.review.onlyTeams')}</Text>;
  return teamSides.map((side) => <SignTeam key={side} view={view} words={words} side={side} />);
}

function SignTeam({ view, words, side }: { view: MatchView; words: Words; side: Side }) {
  const { t } = useI18n();
  const team = words.team(side);
  return (
    <SignStep
      view={view}
      words={words}
      label={t('mobile.review.sign', { team })}
      why={whyNotSign(t, words, view, side)}
      isSigned={signatureOf(view.match, side) !== undefined}
      ask={(score) => ({
        title: t('mobile.review.askTitle'),
        text: t('mobile.review.askText', { team, score }),
        send: (recordHash) => view.sign(side, recordHash),
        done: t('mobile.review.signed', { team }),
      })}
      texts={{ lost: t('mobile.review.lost'), unknown: t('mobile.review.unknown') }}
    />
  );
}
