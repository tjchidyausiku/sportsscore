import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  /** BullMQ key prefix; it must match the API's, or jobs never reach this worker. */
  QUEUE_PREFIX: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/)
    .default('ss'),
  WORKER_HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(4100),
  /** How often missing or outdated tables are queued again. */
  STANDINGS_SWEEP_SECONDS: z.coerce.number().int().min(1).max(86400).default(300),
  /** `log` sends nothing and writes counts only; `expo` sends notifications to phones. */
  PUSH_PROVIDER: z.enum(['log', 'expo']).default('log'),
  /** Of the Expo project, when it asks for one. It travels in a header. */
  EXPO_ACCESS_TOKEN: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .regex(/^[\x21-\x7e]+$/)
      .optional(),
  ),
  /** Our project at Expo. Phones whose token is of another project are forgotten. */
  EXPO_PROJECT: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .regex(/^@[\w.-]+\/[\w.-]+$/)
      .optional(),
  ),
});

export type WorkerConfig = z.infer<typeof schema>;

/** Validate the environment; throws one message naming every missing or bad variable. */
export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid worker environment: ${problems}`);
  }
  return result.data;
}

/** What works, but not as it should; for the log at the start. */
export function configWarning(config: WorkerConfig): string | null {
  return config.PUSH_PROVIDER === 'expo' && config.EXPO_PROJECT === undefined
    ? 'EXPO_PROJECT is not set: phones with push tokens of other projects are not forgotten, and each project costs extra requests'
    : null;
}
