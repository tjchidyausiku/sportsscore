'use client';

import { useState } from 'react';
import type { FormState } from '@/lib/forms';

/**
 * What an edit form's inputs are filled with: the page's values when the form was
 * drawn or last submitted. A refresh in between (another form on the page was saved)
 * does not reliably change what the inputs show, so it must not change this either.
 */
export function useFilled<T>(state: FormState, current: T): T {
  const [filled, setFilled] = useState({ state, values: current });
  if (filled.state === state) return filled.values;
  setFilled({ state, values: current });
  return current;
}

/**
 * Posts what each input was filled with, as `<name>Was`, so the action can tell what
 * was changed (`changedValue`). After a refused save (`typed`) it stays what it was.
 */
export function FilledInputs({
  values,
  typed,
}: {
  values: Record<string, string>;
  typed: FormState['values'];
}) {
  return Object.entries(values).map(([name, value]) => (
    <input
      key={name}
      type="hidden"
      name={`${name}Was`}
      defaultValue={typed ? typed[`${name}Was`] : value}
    />
  ));
}
