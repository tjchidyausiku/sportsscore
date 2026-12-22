import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  SMTP_URL: z.string().min(1),
  WEB_ORIGIN: z.string().url(),
  MAIL_FROM: z.string().min(3).default('no-reply@sportsscore.local'),
  /** BullMQ key prefix; e2e uses its own so it never touches real queues. */
  QUEUE_PREFIX: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/)
    .default('ss'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
});

export type AppConfig = z.infer<typeof schema>;

export const CONFIG = Symbol('CONFIG');

/** Validate environment into a typed config; throws listing every bad key. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${problems}`);
  }
  return result.data;
}
