import { getLinkingURL } from 'expo-linking';

/**
 * Links into the app that arrive while it is still starting. The router takes a link only
 * at its first look and once it listens; one that comes between the two is lost. One that comes
 * later, but before the first page is there, opens without Home behind it. So links wait here
 * for the first page, and then the phone is asked whether there was one more.
 */

let ready = false;
let waiting: (() => void)[] = [];
/** What the router was given since the app started. */
const given = new Set<string>();

/** `sportsscore://match/a/b` is `/match/a/b`. Always a page of the app, whatever the link says. */
const pathOf = (url: string): string =>
  `/${url.replace(/^[a-z][a-z\d+.-]*:/i, '').replace(/^\/+/, '')}`;

/** For `app/+native-intent.ts`: the router asks this about every link before it opens it. */
export function takeLink(url: string, initial: boolean): string | Promise<string> {
  given.add(pathOf(url));
  if (initial || ready) return url;
  return new Promise((resolve) => waiting.push(() => resolve(url)));
}

/** The first page is there. Returns what to do when the app is taken down. */
export function openWaitingLinks(open: (path: string) => void): () => void {
  ready = true;
  const url = getLinkingURL();
  if (url && !given.has(pathOf(url))) {
    given.add(pathOf(url));
    open(pathOf(url));
  }
  for (const go of waiting) go();
  waiting = [];
  return () => {
    ready = false;
    given.clear();
  };
}
