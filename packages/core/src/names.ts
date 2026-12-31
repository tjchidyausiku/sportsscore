/** Upper and lower case, and how many spaces there are, make no other name. */
const plain = (name: string): string =>
  name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Whether another referee signed than the one who was appointed at that moment. Nobody stands in
 * for anybody while nobody is appointed.
 */
export function isStandIn(signOff: { name: string; appointedName: string | null }): boolean {
  const { name, appointedName } = signOff;
  return appointedName !== null && plain(name) !== plain(appointedName);
}
