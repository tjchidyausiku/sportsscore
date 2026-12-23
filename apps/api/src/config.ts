import { EXAMPLE_INTERNAL_API_TOKEN, isLocalUrl } from '@ss/core';
import { resolve } from 'node:path';
import { z } from 'zod';

/** The same three levels up from `src/` and from the built `dist/`. */
const REPO_ROOT = resolve(__dirname, '../../..');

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
  /** Uploaded images. A relative path is taken from the repo root. */
  MEDIA_DIR: z
    .string()
    .min(1)
    .default('.data/media')
    .transform((dir) => resolve(REPO_ROOT, dir)),
  /** How long a public answer may be cached. */
  PUBLIC_CACHE_SECONDS: z.coerce.number().int().min(0).default(30),
  /** Public requests a minute per client. */
  PUBLIC_RATE_LIMIT: z.coerce.number().int().min(1).default(120),
  /** New phones an hour per address. */
  DEVICE_REGISTRATION_LIMIT: z.coerce.number().int().min(1).default(300),
  /**
   * Shared with the web server, whose public requests are not rate limited. Unset
   * or empty: nobody is exempt. Printable ASCII, since it travels in a header.
   */
  INTERNAL_API_TOKEN: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .string()
      .min(32)
      .regex(/^[\x21-\x7e]+$/)
      .optional(),
  ),
  /** Proxies in front of the API, whose X-Forwarded-For entries are believed. */
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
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
  const config = result.data;
  if (config.INTERNAL_API_TOKEN === EXAMPLE_INTERNAL_API_TOKEN && !isLocalUrl(config.WEB_ORIGIN)) {
    throw new Error(
      'Invalid environment configuration: INTERNAL_API_TOKEN: the value in .env.example is public; set a random one of your own',
    );
  }
  return config;
}

/** What to log at the start of a deployed API without a token, or null. */
export function missingTokenWarning(config: AppConfig): string | null {
  if (config.INTERNAL_API_TOKEN || isLocalUrl(config.WEB_ORIGIN)) return null;
  return 'WARNING: INTERNAL_API_TOKEN is not set. All visitors of the public websites share one rate limit and will see errors. Set the same random value for the API and the web server.';
}
