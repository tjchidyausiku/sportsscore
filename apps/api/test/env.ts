import { tmpdir } from 'node:os';
import { TEST_QUEUE_PREFIX } from './prefix';

// Runs in every test worker before modules load: point the API at the test DB.
if (!process.env.DATABASE_URL_TEST) throw new Error('DATABASE_URL_TEST must be set');
process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;
// Own BullMQ prefix: tests clean it up and never touch the dev queues.
process.env.QUEUE_PREFIX = TEST_QUEUE_PREFIX;
// Never the dev media folder; specs that upload make (and remove) their own.
process.env.MEDIA_DIR = `${tmpdir()}/ss-media-test`;
// Every spec calls from one address: high enough that none is throttled. The
// rate limit specs set their own.
process.env.PUBLIC_RATE_LIMIT = '100000';
process.env.DEVICE_REGISTRATION_LIMIT = '100000';
process.env.PUBLIC_CACHE_SECONDS = '1';
// Set (not left out), so a developer's .env cannot change what is tested.
process.env.INTERNAL_API_TOKEN = '';
process.env.TRUST_PROXY = '0';
