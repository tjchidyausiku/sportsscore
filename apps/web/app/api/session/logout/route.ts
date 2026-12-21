import { NextResponse, type NextRequest } from 'next/server';
import { publicApi } from '@/lib/api';
import { forbiddenOrigin, isTrustedOrigin, noStore } from '@/lib/http';
import { revokeRefreshToken } from '@/lib/refresh';
import { clearSession, REFRESH_COOKIE } from '@/lib/session';

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!isTrustedOrigin(req)) return forbiddenOrigin();
  const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value;
  if (refreshToken) {
    // Stop serving any remembered rotation for this session in this process...
    revokeRefreshToken(refreshToken);
    // ...and revoke the token family at the API, so a pair a racing request
    // obtained just before is dead too (its access JWT stays valid until it
    // expires, at most 15 min: it's stateless). Best effort: cookies are
    // cleared either way.
    await publicApi()
      .auth.logout(refreshToken)
      .catch(() => undefined);
  }
  const res = NextResponse.json({ ok: true });
  clearSession(res.cookies);
  return noStore(res);
}
