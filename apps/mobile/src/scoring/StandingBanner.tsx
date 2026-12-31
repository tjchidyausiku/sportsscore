import { useI18n } from '@/i18n';
import { Banner } from '@/ui';
import type { Standing } from './report';
import { sentence, type Words } from './words';

/** How far the result is the official one, in words. */
export function StandingBanner({ standing, words }: { standing: Standing; words: Words }) {
  const { t } = useI18n();
  switch (standing.kind) {
    case 'official':
      return <Banner tone="info" text={t('mobile.report.official')} />;
    case 'confirmed':
      return <Banner tone="info" text={t('mobile.review.confirmed')} />;
    case 'league':
      return <Banner tone="info" text={t('mobile.review.league')} />;
    case 'provisional':
      return <Banner tone="warning" text={t('mobile.review.provisional')} />;
    case 'referee':
      return <Banner tone="warning" text={t('mobile.report.refereeMissing')} />;
    case 'updating':
      return <Banner tone="warning" text={t('mobile.review.updating')} />;
    case 'typed':
      return standing.refused ? (
        <Banner tone="error" text={words.reason('scoring.resultEntered')} />
      ) : (
        <Banner tone="info" text={t('mobile.report.typed')} />
      );
    case 'abandoned':
      return <Banner tone="warning" text={t('mobile.report.abandoned')} />;
    case 'notFinished':
      return <Banner tone="warning" text={t('mobile.report.notFinished')} />;
    case 'refused': {
      const reason = sentence(words.reason(standing.problem.error));
      return <Banner tone="error" text={t('mobile.report.refused', { reason })} />;
    }
    case 'waiting': {
      const { count } = standing;
      const text = count === 1 ? 'mobile.report.waiting.one' : 'mobile.report.waiting.many';
      return <Banner tone="warning" text={t(text, { count })} />;
    }
    case 'others': {
      const { score } = standing;
      return score === null ? (
        <Banner tone="warning" text={t('mobile.report.othersFinish')} />
      ) : (
        <Banner tone="info" text={t('mobile.report.others', { score: words.scoreOf(score) })} />
      );
    }
    case 'outdated': {
      const score = words.scoreOf(standing.score);
      return <Banner tone="warning" text={t('mobile.report.outdated', { score })} />;
    }
    case 'changed': {
      const reason = sentence(words.reason(standing.key));
      return <Banner tone="error" text={t('mobile.report.changed', { reason })} />;
    }
  }
}
