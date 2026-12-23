import type { PublicNewsListItem } from '@ss/sdk';

/** A post in a list: its date, its title as a link, and how it starts. */
export function NewsItem({
  post,
  day,
  heading: Heading,
}: {
  post: PublicNewsListItem;
  /** The publishing day as text. */
  day: string;
  heading: 'h2' | 'h3';
}) {
  return (
    <article className="flex min-w-0 flex-col gap-1 [overflow-wrap:anywhere]">
      <time dateTime={post.publishedAt} className="text-xs text-slate-600">
        {day}
      </time>
      <Heading className={Heading === 'h2' ? 'text-lg font-bold' : 'font-semibold'}>
        <a
          href={`/news/${encodeURIComponent(post.slug)}`}
          className="underline decoration-slate-300 underline-offset-4 hover:decoration-current"
        >
          {post.title}
        </a>
      </Heading>
      <p className="text-sm text-slate-700">{post.excerpt}</p>
    </article>
  );
}
