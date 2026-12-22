import type { FormState } from './forms';

/**
 * The squad form's unsaved state: the rows' field values by name (`shirt:<id>`,
 * `position:<id>`), the ticked removals and the search box text. One shape for a
 * search, an Add and a failed Save, so none of them loses an edit.
 */
export interface SquadDraft {
  values: Record<string, string>;
  remove: string[];
  q: string;
}

/** What the squad form's action hands back. A search returns `results`; nothing is saved. */
export interface SquadState extends Pick<FormState, 'error'> {
  draft?: SquadDraft;
  results?: { id: string; name: string }[];
  moreResults?: boolean;
}
