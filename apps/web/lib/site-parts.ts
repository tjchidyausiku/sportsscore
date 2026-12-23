import 'server-only';

/**
 * Loads the parts of a public page. One that fails is logged and becomes null, so
 * that the rest of the page still shows.
 */
export function pageParts(slug: string, page: string) {
  let failed = false;
  return {
    load: async <T>(name: string, part: Promise<T>): Promise<T | null> => {
      try {
        return await part;
      } catch (err) {
        failed = true;
        console.error(`[site] ${slug}: ${name} left out of the ${page} page`, err);
        return null;
      }
    },
    /** Whether any part has failed so far. */
    failed: () => failed,
  };
}
