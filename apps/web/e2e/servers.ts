/**
 * Where the Playwright run's own servers listen. They are deliberately not the
 * dev ports (:3000, :4000, :4100): another project may own :4000, and a dev
 * worker must never take e2e jobs. playwright.config.ts starts all three.
 */
export const WEB_URL = 'http://localhost:3100';
export const API_PORT = 4200;
export const API_URL = `http://localhost:${API_PORT}`;
export const WORKER_HEALTH_PORT = 4210;
export const WORKER_HEALTH_URL = `http://localhost:${WORKER_HEALTH_PORT}/health`;
/** BullMQ key prefix shared by the e2e API and worker, apart from the dev `ss` one. */
export const E2E_QUEUE_PREFIX = 'ss-e2e';
