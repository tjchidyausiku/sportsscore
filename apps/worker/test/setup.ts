import { assertWorkerTestEnv } from './guard';

// Runs in every test worker before the tests: no test may reach another database.
assertWorkerTestEnv(process.env, process.env.SS_GUARD_DEV_DATABASE_URL);
