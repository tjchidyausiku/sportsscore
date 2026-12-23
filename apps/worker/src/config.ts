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
