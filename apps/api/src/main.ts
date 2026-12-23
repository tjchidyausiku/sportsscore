import { createApp } from './app';
import { loadConfig, missingTokenWarning } from './config';

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const warning = missingTokenWarning(config);
  if (warning) console.warn(warning);
  const app = await createApp(config);
  await app.listen(config.PORT);
  console.log(`API listening on :${config.PORT}`);
}

bootstrap().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
