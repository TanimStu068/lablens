import { describe, expect, it } from 'vitest';
import { loadServerConfig, serverConfigSchema } from './config.js';

const baseEnv = {
  LABLENS_STUDENT_TOKEN: 'student-token',
  LABLENS_INSTRUCTOR_TOKEN: 'instructor-token',
};

describe('loadServerConfig', () => {
  it('falls back to defaults when optional variables are absent', () => {
    const config = loadServerConfig(baseEnv);
    expect(config).toEqual({
      host: '127.0.0.1',
      port: 4317,
      logLevel: 'info',
      databasePath: './data/lablens.sqlite',
      studentToken: 'student-token',
      instructorToken: 'instructor-token',
      rateLimitMax: 300,
      rateLimitWindowMs: 60_000,
      docsRoutePrefix: '/docs',
      corsOrigins: [],
      bodyLimitBytes: 1_048_576,
    });
  });

  it('reads values from the environment', () => {
    const config = loadServerConfig({
      ...baseEnv,
      LABLENS_SERVER_HOST: '0.0.0.0',
      LABLENS_SERVER_PORT: '8080',
      LABLENS_LOG_LEVEL: 'debug',
      LABLENS_DATABASE_PATH: '/tmp/lablens.sqlite',
      LABLENS_RATE_LIMIT_MAX: '10',
      LABLENS_RATE_LIMIT_WINDOW_MS: '5000',
      LABLENS_DOCS_ROUTE_PREFIX: '/api-docs',
    });

    expect(config).toEqual({
      host: '0.0.0.0',
      port: 8080,
      logLevel: 'debug',
      databasePath: '/tmp/lablens.sqlite',
      studentToken: 'student-token',
      instructorToken: 'instructor-token',
      rateLimitMax: 10,
      rateLimitWindowMs: 5000,
      docsRoutePrefix: '/api-docs',
      corsOrigins: [],
      bodyLimitBytes: 1_048_576,
    });
  });

  it('requires the student token', () => {
    expect(() => loadServerConfig({ LABLENS_INSTRUCTOR_TOKEN: 'instructor-token' })).toThrow();
  });

  it('requires the instructor token', () => {
    expect(() => loadServerConfig({ LABLENS_STUDENT_TOKEN: 'student-token' })).toThrow();
  });

  it('rejects a non-numeric port', () => {
    expect(() => loadServerConfig({ ...baseEnv, LABLENS_SERVER_PORT: 'abc' })).toThrow();
  });

  it('rejects an out-of-range port', () => {
    expect(() => loadServerConfig({ ...baseEnv, LABLENS_SERVER_PORT: '70000' })).toThrow();
  });

  it('rejects an unknown log level', () => {
    expect(() => loadServerConfig({ ...baseEnv, LABLENS_LOG_LEVEL: 'chatty' })).toThrow();
  });

  it('rejects a non-positive rate limit', () => {
    expect(() => loadServerConfig({ ...baseEnv, LABLENS_RATE_LIMIT_MAX: '0' })).toThrow();
  });

  it('rejects a docs prefix that is not an absolute path', () => {
    expect(() => loadServerConfig({ ...baseEnv, LABLENS_DOCS_ROUTE_PREFIX: 'docs' })).toThrow();
  });
});

describe('serverConfigSchema', () => {
  it('applies defaults for missing fields', () => {
    expect(
      serverConfigSchema.parse({
        studentToken: 'a',
        instructorToken: 'b',
      }).port,
    ).toBe(4317);
  });
});
