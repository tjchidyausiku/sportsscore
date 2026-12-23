import 'server-only';
import type { FormState } from './forms';

/** The chosen file of a logo form, as the SDK wants it; the form's error when none was chosen. */
export async function readLogo(
  form: FormData,
): Promise<{ bytes: Uint8Array; contentType: string } | { failed: FormState }> {
  const file = form.get('logo');
  // A browser sends an empty, nameless file when none is chosen.
  if (!(file instanceof File) || file.size === 0) return { failed: { error: 'site.logo.choose' } };
  return {
    bytes: new Uint8Array(await file.arrayBuffer()),
    // The API refuses anything but PNG, JPEG and WebP, with its own message.
    contentType: file.type || 'application/octet-stream',
  };
}
