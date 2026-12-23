import { tmpdir } from 'node:os';

// Runs in every test worker before modules load: point the API at the test DB.
if (!process.env.DATABASE_URL_TEST) throw new Error('DATABASE_URL_TEST must be set');
process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;
// Own BullMQ prefix: tests clean it up and never touch the dev queues.
process.env.QUEUE_PREFIX = 'ss-test';
// Never the dev media folder; specs that upload make (and remove) their own.
process.env.MEDIA_DIR = `${tmpdir()}/ss-media-test`;
