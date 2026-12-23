/** The value of INTERNAL_API_TOKEN in .env.example: public, so no secret. */
export const EXAMPLE_INTERNAL_API_TOKEN = 'dev-internal-api-token-change-me-00000';

const LOCAL_URL =
  /^https?:\/\/(?:(?:[a-z0-9.-]+\.)?localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i;

/** Whether an http(s) URL leads to this machine only, as in development and tests. */
export const isLocalUrl = (url: string): boolean => LOCAL_URL.test(url);
