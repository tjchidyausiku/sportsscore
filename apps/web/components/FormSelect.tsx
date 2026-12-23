'use client';

import type { ComponentPropsWithoutRef } from 'react';

/**
 * An uncontrolled select for a form with a Server Action. React resets such a form after
 * every action, back to the select's first defaultValue: a changed one is not applied to a
 * mounted select. Keyed on its default, the select is a new element that shows it.
 */
export function FormSelect({
  defaultValue,
  ...props
}: Omit<ComponentPropsWithoutRef<'select'>, 'defaultValue' | 'value'> & { defaultValue: string }) {
  return <select key={defaultValue} className="input" defaultValue={defaultValue} {...props} />;
}
