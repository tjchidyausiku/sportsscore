/** Invitation tokens are base64url of 32 random bytes (see the API's InvitationsService). */
export function isInviteToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(token);
}
