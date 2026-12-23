import { relayCached } from '@/lib/relay';

/** Headers passed on from the API; nothing else of its response is. */
const PASSED = ['content-type', 'content-disposition', 'cache-control'];
/** The feed's own filters. Any other parameter of the address is dropped. */
const FILTERS = ['teamId', 'divisionId'];

/** The calendar feed of the site, or of one team or division, as the API writes it. */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await params;
  const asked = new URL(req.url).searchParams;
  const query = new URLSearchParams();
  // Repeats too: the API answers 404 to them, and not with a feed of something else.
  for (const name of FILTERS) for (const value of asked.getAll(name)) query.append(name, value);
  return relayCached(`/sites/${encodeURIComponent(slug)}/calendar.ics?${query}`, PASSED, 503);
}
