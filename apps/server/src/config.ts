import { z } from 'zod';

/**
 * Server configuration, resolved from environment variables.
 *
 * No secret is ever hard-coded. The API key is only consumed by the AI client
 * package and never surfaces here; the auth tokens are read once at startup
 * and are never logged or echoed in error messages.
 */
export const serverConfigSchema = z.object({
  host: z.string().min(1).default('127.0.0.1'),
  port: z.number().int().min(1).max(65_535).default(4317),
  logLevel: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  databasePath: z.string().min(1).default('./data/lablens.sqlite'),

  /** Bearer token for the student role. */
  studentToken: z.string().min(1),
  /** Bearer token for the instructor role. */
  instructorToken: z.string().min(1),

  /** Maximum requests allowed per client per rate-limit window. */
  rateLimitMax: z.number().int().positive().default(300),
  /** Rate-limit window length in milliseconds. */
  rateLimitWindowMs: z.number().int().positive().default(60_000),

  /** Serve the Swagger UI at this route prefix. */
  docsRoutePrefix: z.string().startsWith('/').default('/docs'),

  /**
   * The origins allowed to call the API from a browser.
   *
   * An empty list means "same-origin only": no cross-origin request is
   * answered with CORS headers. The web app is normally served by the same
   * host, so the default is the safe one.
   */
  corsOrigins: z.array(z.string().min(1)).default([]),

  /**
   * The largest request body the server accepts, in bytes.
   *
   * A session upload is the biggest legitimate request — a few hundred
   * commands — so a megabyte is generous while still refusing the multi-
   * gigabyte payloads a body-limit is there to stop.
   */
  bodyLimitBytes: z.number().int().positive().default(1_048_576),
});
export type ServerConfig = z.infer<typeof serverConfigSchema>;

/**
 * Reads server configuration from an environment map.
 *
 * @throws When the auth tokens are missing — the server refuses to start
 *   without them rather than running unauthenticated.
 */
export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return serverConfigSchema.parse({
    host: env['LABLENS_SERVER_HOST'] ?? undefined,
    port: env['LABLENS_SERVER_PORT'] === undefined ? undefined : Number(env['LABLENS_SERVER_PORT']),
    logLevel: env['LABLENS_LOG_LEVEL'] ?? undefined,
    databasePath: env['LABLENS_DATABASE_PATH'] ?? undefined,
    studentToken: env['LABLENS_STUDENT_TOKEN'] ?? undefined,
    instructorToken: env['LABLENS_INSTRUCTOR_TOKEN'] ?? undefined,
    rateLimitMax:
      env['LABLENS_RATE_LIMIT_MAX'] === undefined
        ? undefined
        : Number(env['LABLENS_RATE_LIMIT_MAX']),
    rateLimitWindowMs:
      env['LABLENS_RATE_LIMIT_WINDOW_MS'] === undefined
        ? undefined
        : Number(env['LABLENS_RATE_LIMIT_WINDOW_MS']),
    docsRoutePrefix: env['LABLENS_DOCS_ROUTE_PREFIX'] ?? undefined,
    corsOrigins:
      env['LABLENS_CORS_ORIGINS'] === undefined
        ? undefined
        : env['LABLENS_CORS_ORIGINS']
            .split(',')
            .map((origin) => origin.trim())
            .filter((origin) => origin.length > 0),
    bodyLimitBytes:
      env['LABLENS_BODY_LIMIT_BYTES'] === undefined
        ? undefined
        : Number(env['LABLENS_BODY_LIMIT_BYTES']),
  });
}
