import { NextResponse, type NextRequest } from 'next/server';
import { publicApi } from '@/lib/api';
import {
  errorResponse,
  forbiddenOrigin,
  isTrustedOrigin,
  noStore,
  readJson,
  str,
} from '@/lib/http';
import { writeSession } from '@/lib/session';

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!isTrustedOrigin(req)) return forbiddenOrigin();
  const body = await readJson(req);
  if (!body) return NextResponse.json({ error: 'errors.validation' }, { status: 400 });

  try {
    const result = await publicApi().auth.login({
      email: str(body.email),
      password: str(body.password),
    });
    const res = NextResponse.json({ ok: true });
    writeSession(res.cookies, result);
    return noStore(res);
  } catch (err) {
    return noStore(errorResponse(err));
  }
}
