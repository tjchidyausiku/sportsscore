/** A `mailto:` link to one address. `?`, `&` and `%` are legal in an address, so it is encoded. */
export function mailtoHref(email: string): string {
  const at = email.lastIndexOf('@');
  return `mailto:${encodeURIComponent(email.slice(0, at))}@${encodeURIComponent(email.slice(at + 1))}`;
}

/** One number as people write it: digits with spaces, dots, hyphens and brackets. */
const PHONE = /^\+?[\d\s.()-]+$/;

/** A `tel:` link, or null when the text (which is free) is not one plain phone number. */
export function telHref(phone: string): string | null {
  const text = phone.trim();
  if (!PHONE.test(text)) return null;
  const international = text.startsWith('+');
  // "+44 (0)20": the bracketed zero is only dialled inside the country.
  const digits = (international ? text.replace('(0)', '') : text).replace(/\D/g, '');
  if (digits.length < 3 || digits.length > 15) return null;
  return `tel:${international ? '+' : ''}${digits}`;
}
