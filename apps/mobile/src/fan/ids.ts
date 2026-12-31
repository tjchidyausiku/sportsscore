import { validateSlug } from '@ss/core';

/** Checked before anything from a link gets into an address or a key of storage. */

const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** As the API makes them: at most 80, of single words with hyphens. */
const POST_SLUG = /^[a-z0-9-]{1,80}$/;

const isText = (value: unknown): value is string => typeof value === 'string';

/** The short name of an organisation that can have a public site. */
export const isSlug = (value: unknown): value is string =>
  isText(value) && validateSlug(value) === 'ok';
export const isId = (value: unknown): value is string => isText(value) && ID.test(value);
export const isPostSlug = (value: unknown): value is string =>
  isText(value) && POST_SLUG.test(value);
