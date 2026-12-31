import { isSignOffName } from '@ss/scoring';
import { useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { Button, Text, TextField } from '@/ui';
import { SIDES } from './rules';
import { Section } from './Section';
import { isRefereeHere, refereeOf, signatureOf, whyNotYet } from './signing';
import { SignStep } from './SignStep';
import type { MatchView } from './useMatch';
import type { Words } from './words';

/** The name of the appointed referee; null for nobody. */
export const appointedReferee = ({ pack }: MatchView): string | null =>
  pack.officials.find(({ role }) => role === 'REFEREE')?.name ?? null;

/**
 * Where the referee signs a match of two teams, before them, on the phone of one of them. Folded
 * away while nobody has to: a referee who is there can still sign, or another one than before.
 */
export function RefereeStep({ view, words }: { view: MatchView; words: Words }) {
  const { t } = useI18n();
  const { match, pack } = view;
  const [isOpen, setIsOpen] = useState(false);
  const { verification } = match.record;
  if (verification !== 'provisional' && verification !== 'confirmed') return null;
  const hasSigned = refereeOf(match) !== undefined;
  const isFirst = pack.state.refereeMustSign && !hasSigned;
  const isHere = isRefereeHere(view);
  if (!isFirst && !isHere) return null;
  if (!isFirst && !isOpen) {
    const label = hasSigned ? 'mobile.referee.change' : 'mobile.referee.here';
    return <Button kind="secondary" label={t(label)} onPress={() => setIsOpen(true)} />;
  }
  return (
    <Section title={t(isFirst ? 'mobile.referee.first' : 'mobile.referee.title')}>
      {isHere ? (
        <Form view={view} words={words} onSigned={() => setIsOpen(false)} />
      ) : (
        <Text>{t('mobile.referee.elsewhere')}</Text>
      )}
    </Section>
  );
}

function Form(props: { view: MatchView; words: Words; onSigned: () => void }) {
  const { view, words, onSigned } = props;
  const { t } = useI18n();
  /** Null until they change it. */
  const [typed, setTyped] = useState<string | null>(null);
  const name = typed ?? appointedReferee(view) ?? '';
  const [one, other] = SIDES.filter((side) => signatureOf(view.match, side));
  return (
    <View style={{ gap: 12, paddingTop: 8 }}>
      <Text>{t('mobile.referee.hand')}</Text>
      {one && (
        <Text kind="strong">
          {other
            ? t('mobile.referee.again.both')
            : t('mobile.referee.again.one', { team: words.team(one) })}
        </Text>
      )}
      <TextField
        label={t('mobile.referee.name')}
        value={name}
        onChangeText={setTyped}
        maxLength={120}
        autoCapitalize="words"
        autoComplete="off"
        autoCorrect={false}
        importantForAutofill="no"
        textContentType="none"
      />
      <Text muted>{t('mobile.signOff.privacy')}</Text>
      <SignStep
        view={view}
        words={words}
        label={t('mobile.referee.sign')}
        why={whyNotYet(t, words, view)}
        isSigned={false}
        ask={(score) => {
          if (!isSignOffName(name)) return t('mobile.referee.needsName');
          const signed = name.trim();
          return {
            title: t('mobile.referee.askTitle'),
            text: t('mobile.referee.askText', { name: signed, score }),
            send: (recordHash) => view.refereeSign(signed, recordHash),
            done: t('mobile.referee.signed', { name: signed }),
          };
        }}
        texts={{ lost: t('mobile.referee.lost'), unknown: t('mobile.referee.unknown') }}
        refused={(key) => (key === 'scoring.teamForbidden' ? t('mobile.referee.elsewhere') : null)}
        onSigned={onSigned}
      />
    </View>
  );
}
