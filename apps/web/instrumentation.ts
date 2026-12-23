/** Next runs this once, before the server answers anything. */
export async function register(): Promise<void> {
  // Not while building, which needs no settings of the place where it will run.
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (process.env.NEXT_PHASE === 'phase-production-build') return;
  const { checkSettings } = await import('./lib/env');
  try {
    checkSettings();
  } catch (err) {
    // Next would log an error from here and go on, answering 500 to everything.
    console.error(`The web server does not start: ${(err as Error).message}`);
    process.exit(1);
  }
}
