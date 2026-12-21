import { isLocale } from '@ss/i18n';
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

  const locale = str(body.locale);
  try {
    const result = await publicApi().auth.register({
      displayName: str(body.displayName),
      email: str(body.email),
      password: str(body.password),
      ...(isLocale(locale) ? { locale } : {}),
    });
    const res = NextResponse.json({ ok: true }, { status: 201 });
    writeSession(res.cookies, result);
    return noStore(res);
  } catch (err) {
    return noStore(errorResponse(err));
  }
}
