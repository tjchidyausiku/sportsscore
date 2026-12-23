const MAX_EXCERPT = 200;

/** Splits between what a reader sees as characters, so no emoji is cut apart. */
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/**
 * The start of a text on one line, at most 200 characters (code points). A
 * longer text is cut after a whole word and ends in an ellipsis; a single word
 * too long for that is cut inside.
 */
export function excerpt(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  let head = '';
  let length = 0;
  // `head` with the ellipsis must fit; `end` is how much fits without one.
  let end = 0;
  for (const { segment } of segmenter.segment(line)) {
    const size = [...segment].length;
    if (length + size > MAX_EXCERPT) break;
    length += size;
    end += segment.length;
    if (length < MAX_EXCERPT) head += segment;
  }
  if (end === line.length) return line;
  const space = line[head.length] === ' ' ? head.length : head.lastIndexOf(' ');
  return `${(space > 0 ? head.slice(0, space) : head).trimEnd()}…`;
}
