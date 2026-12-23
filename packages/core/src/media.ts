/** Uploaded images are stored as `<uuid>.webp` and linked as `/media/<key>`. */
const MEDIA_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/;
const PREFIX = '/media/';

/** Check before a key is used in a file path or a URL. */
export function isMediaKey(value: string): boolean {
  return MEDIA_KEY.test(value);
}

export function mediaUrl(key: string): string {
  return PREFIX + key;
}

/** The key behind a stored logoUrl, or null for anything that is not one of ours. */
export function mediaKeyFromUrl(url: string | null): string | null {
  if (!url?.startsWith(PREFIX)) return null;
  const key = url.slice(PREFIX.length);
  return isMediaKey(key) ? key : null;
}
