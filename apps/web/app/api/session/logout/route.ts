import { NextResponse, type NextRequest } from 'next/server';
import { publicApi } from '@/lib/api';
import { forbiddenOrigin, isTrustedOrigin, noStore } from '@/lib/http';
import { clearSession, REFRESH_COOKIE } from '@/lib/session';

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!isTrustedOrigin(req)) return forbiddenOrigin();
  const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value;
  if (refreshToken) {
    // Revoke server-side; the cookies are cleared either way.
    await publicApi()
      .auth.logout(refreshToken)
      .catch(() => undefined);
  }
  const res = NextResponse.json({ ok: true });
  clearSession(res.cookies);
  return noStore(res);
}
