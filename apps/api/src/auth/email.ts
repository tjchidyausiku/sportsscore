/** The single email normalisation rule, shared by register and login. */
export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}
