import { officialRole } from '@ss/i18n';
import { useI18n } from '@/i18n';
import { Fact, Section } from './Section';
import type { MatchView } from './useMatch';

/** Who was appointed to the match, by role. Nothing when nobody is. */
export function Officials({ view }: { view: MatchView }) {
  const { t } = useI18n();
  const { officials } = view.pack;
  if (officials.length === 0) return null;
  return (
    <Section title={t('officials.title')}>
      {officials.map(({ role, name }) => (
        <Fact key={role} title={t('officials.line', { role: officialRole(t, role), name })} />
      ))}
    </Section>
  );
}
