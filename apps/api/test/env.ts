// Runs in every test worker before modules load: point the API at the test DB.
if (!process.env.DATABASE_URL_TEST) throw new Error('DATABASE_URL_TEST must be set');
process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;
