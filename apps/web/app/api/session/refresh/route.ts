import { NextResponse, type NextRequest } from 'next/server';
import { errorResponse, forbiddenOrigin, isTrustedOrigin, noStore } from '@/lib/http';
import { refreshSession } from '@/lib/refresh';
import { clearSession, REFRESH_COOKIE, writeSession } from '@/lib/session';

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!isTrustedOrigin(req)) return forbiddenOrigin();
  const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value;
  if (!refreshToken) {
    return noStore(NextResponse.json({ error: 'auth.unauthorized' }, { status: 401 }));
  }
  try {
    const pair = await refreshSession(refreshToken);
    if (!pair) {
      const res = NextResponse.json({ error: 'auth.invalidRefreshToken' }, { status: 401 });
      clearSession(res.cookies);
      return noStore(res);
    }
    const res = NextResponse.json({ ok: true });
    writeSession(res.cookies, pair);
    return noStore(res);
  } catch (err) {
    return noStore(errorResponse(err));
  }
}
