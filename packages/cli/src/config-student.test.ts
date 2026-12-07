import { describe, expect, it } from 'vitest';
import { resolveSettings } from './config.js';
import { cliConfigSchema } from './config.js';

/**
 * Tests for the student identity in the CLI's settings.
 *
 * The identity decides which sessions the server lets this machine read, so
 * where it comes from matters. It is normally a property of the machine, and
 * so it comes from the environment or the saved configuration. A flag can
 * override it for the case where one machine records for two students, and
 * when it does the flag wins.
 */

const baseConfig = cliConfigSchema.parse({
  version: 1,
  serverUrl: 'http://127.0.0.1:4317',
  token: 'a-token',
  updatedAt: '2024-05-01T10:00:00.000Z',
});

describe('resolveSettings — the student identity', () => {
  it('is taken from the saved configuration', () => {
    const config = cliConfigSchema.parse({
      ...baseConfig,
      studentId: 'ada',
    });

    const settings = resolveSettings({ config, env: {} });

    expect(settings.studentId).toBe('ada');
    expect(settings.studentIdSource).toBe('config');
  });

  it('is taken from the environment', () => {
    const settings = resolveSettings({
      config: null,
      env: { LABLENS_STUDENT_ID: 'bob' },
    });

    expect(settings.studentId).toBe('bob');
    expect(settings.studentIdSource).toBe('env');
  });

  it('prefers the environment over the saved configuration', () => {
    const config = cliConfigSchema.parse({ ...baseConfig, studentId: 'ada' });

    const settings = resolveSettings({
      config,
      env: { LABLENS_STUDENT_ID: 'bob' },
    });

    expect(settings.studentId).toBe('bob');
    expect(settings.studentIdSource).toBe('env');
  });

  it('is absent when nothing supplies one', () => {
    const settings = resolveSettings({ config: null, env: {} });

    expect(settings.studentId).toBeUndefined();
    expect(settings.studentIdSource).toBe('none');
  });

  it('ignores an empty environment value', () => {
    const config = cliConfigSchema.parse({ ...baseConfig, studentId: 'ada' });

    const settings = resolveSettings({ config, env: { LABLENS_STUDENT_ID: '' } });

    expect(settings.studentId).toBe('ada');
    expect(settings.studentIdSource).toBe('config');
  });

  it('is taken from the flag when one is given', () => {
    const settings = resolveSettings({
      config: null,
      env: {},
      flagStudentId: 'carol',
    });

    expect(settings.studentId).toBe('carol');
    expect(settings.studentIdSource).toBe('flag');
  });

  it('prefers the flag over the environment', () => {
    const settings = resolveSettings({
      config: null,
      env: { LABLENS_STUDENT_ID: 'bob' },
      flagStudentId: 'carol',
    });

    expect(settings.studentId).toBe('carol');
    expect(settings.studentIdSource).toBe('flag');
  });

  it('prefers the flag over the saved configuration', () => {
    const config = cliConfigSchema.parse({ ...baseConfig, studentId: 'ada' });

    const settings = resolveSettings({
      config,
      env: {},
      flagStudentId: 'carol',
    });

    expect(settings.studentId).toBe('carol');
    expect(settings.studentIdSource).toBe('flag');
  });
});

describe('the stored configuration', () => {
  it('accepts a student identity', () => {
    const parsed = cliConfigSchema.safeParse({
      version: 1,
      serverUrl: 'http://127.0.0.1:4317',
      token: 'a-token',
      studentId: 'ada',
      updatedAt: '2024-05-01T10:00:00.000Z',
    });

    expect(parsed.success).toBe(true);
  });

  it('refuses a student identity that could be a path', () => {
    const parsed = cliConfigSchema.safeParse({
      version: 1,
      serverUrl: 'http://127.0.0.1:4317',
      token: 'a-token',
      studentId: '../root',
      updatedAt: '2024-05-01T10:00:00.000Z',
    });

    expect(parsed.success).toBe(false);
  });

  it('accepts the lab the last recording used', () => {
    const parsed = cliConfigSchema.safeParse({
      version: 1,
      serverUrl: 'http://127.0.0.1:4317',
      token: 'token-value',
      lastLabId: 'deploy-container-behind-nginx',
      updatedAt: '2024-05-01T10:00:00.000Z',
    });

    expect(parsed.success).toBe(true);
  });

  it('refuses a student identity with a separator in it', () => {
    const parsed = cliConfigSchema.safeParse({
      version: 1,
      serverUrl: 'http://127.0.0.1:4317',
      token: 'a-token',
      studentId: 'ada/lovelace',
      updatedAt: '2024-05-01T10:00:00.000Z',
    });

    expect(parsed.success).toBe(false);
  });
});
