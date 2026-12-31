import type { Translator } from '@ss/i18n';
import type { Field } from '@/components/FieldsForm';

/** The setting "The referee must sign" of a competition, for a new one and to change it. */
export const refereeField = (t: Translator, defaultChecked = false): Field => ({
  kind: 'checkbox',
  name: 'refereeMustSign',
  label: t('competitions.refereeMustSign'),
  hint: t('competitions.refereeMustSignHint'),
  defaultChecked,
});
