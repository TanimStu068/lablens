import { serverConfigSchema, type ServerConfig } from '../config.js';

/**
 * A server configuration for tests.
 *
 * Tests need a configuration object, and the configuration has grown fields
 * over time. Building it here rather than in each test file means a new
 * field does not break nine test files at once.
 *
 * The tokens are passed in rather than defaulted, because each test file has
 * its own: the server compares tokens with a constant-time comparison, so a
 * test that used the wrong token would be refused rather than served.
 *
 * The result is the *resolved* configuration: every default has been
 * applied, exactly as `loadServerConfig` would.
 */
export function makeTestConfig(options: {
  readonly studentToken: string;
  readonly instructorToken: string;
  readonly port?: number;
}): ServerConfig {
  // A port of 0 means "let the OS choose a free port". The schema forbids it
  // for the configured server, so it is applied after validation rather than
  // through it.
  const port = options.port ?? 4317;
  const parsed = serverConfigSchema.parse({
    host: '127.0.0.1',
    port: port === 0 ? 4317 : port,
    logLevel: 'silent',
    databasePath: ':memory:',
    studentToken: options.studentToken,
    instructorToken: options.instructorToken,
    rateLimitMax: 1000,
    rateLimitWindowMs: 60_000,
    docsRoutePrefix: '/docs',
  });

  return { ...parsed, port };
}
