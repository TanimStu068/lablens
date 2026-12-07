import { describe, expect, it } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_SERVER_URL,
  cliConfigSchema,
  configFilePath,
  maskToken,
  readConfig,
  resolveSettings,
  tokenFingerprint,
  writeConfig,
} from './config.js';

/**
 * The CLI's stored configuration.
 *
 * The config is what makes `lablens init` worth running: after it, the other
 * commands need no arguments. These tests check that it round-trips, that the
 * precedence is right, and that a token never escapes in the clear.
 */

describe('the configuration store', () => {
  it('writes and reads back a configuration', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'lablens-config-'));
    const path = join(directory, 'config.json');

    const config = cliConfigSchema.parse({
      version: 1,
      serverUrl: 'https://lab.example.com',
      token: 'secret-token-value',
      updatedAt: new Date().toISOString(),
    });

    await writeConfig(config, path);

    const read = await readConfig(path);

    expect(read).not.toBeNull();
    expect(read?.serverUrl).toBe('https://lab.example.com');
    expect(read?.token).toBe('secret-token-value');
  });

  it('treats a missing file as "not set up" rather than an error', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'lablens-config-'));

    expect(await readConfig(join(directory, 'nothing-here.json'))).toBeNull();
  });

  it('treats a corrupt file as "not set up" rather than an error', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'lablens-config-'));
    const path = join(directory, 'config.json');

    await writeConfig(
      cliConfigSchema.parse({
        version: 1,
        serverUrl: 'https://lab.example.com',
        updatedAt: new Date().toISOString(),
      }),
      path,
    );

    // Corrupt it the way a bad edit would: straight onto the disk, past the
    // schema that would have rejected it.
    await writeFile(
      path,
      JSON.stringify({ version: 99, serverUrl: 'not a url', updatedAt: 'yesterday' }),
      'utf8',
    );

    expect(await readConfig(path)).toBeNull();
  });

  it('stores the file where the user can find it', () => {
    const path = configFilePath({ HOME: '/home/someone' });

    expect(path).toBe('/home/someone/.config/lablens/config.json');
  });
});

describe('resolveSettings', () => {
  const config = cliConfigSchema.parse({
    version: 1,
    serverUrl: 'https://saved.example.com',
    token: 'saved-token',
    updatedAt: new Date().toISOString(),
  });

  it('falls back to the default when nothing is configured', () => {
    const settings = resolveSettings({ config: null, env: {} });

    expect(settings.serverUrl).toBe(DEFAULT_SERVER_URL);
    expect(settings.serverUrlSource).toBe('default');
    expect(settings.token).toBeUndefined();
    expect(settings.tokenSource).toBe('none');
  });

  it('uses the saved configuration when there is one', () => {
    const settings = resolveSettings({ config, env: {} });

    expect(settings.serverUrl).toBe('https://saved.example.com');
    expect(settings.serverUrlSource).toBe('config');
    expect(settings.token).toBe('saved-token');
    expect(settings.tokenSource).toBe('config');
  });

  it('lets the environment override the saved configuration', () => {
    const settings = resolveSettings({
      config,
      env: { LABLENS_SERVER_URL: 'https://env.example.com', LABLENS_TOKEN: 'env-token' },
    });

    expect(settings.serverUrl).toBe('https://env.example.com');
    expect(settings.serverUrlSource).toBe('env');
    expect(settings.token).toBe('env-token');
    expect(settings.tokenSource).toBe('env');
  });

  it('lets a flag override everything else', () => {
    const settings = resolveSettings({
      config,
      env: { LABLENS_SERVER_URL: 'https://env.example.com', LABLENS_TOKEN: 'env-token' },
      flagServerUrl: 'https://flag.example.com',
      flagToken: 'flag-token',
    });

    expect(settings.serverUrl).toBe('https://flag.example.com');
    expect(settings.serverUrlSource).toBe('flag');
    expect(settings.token).toBe('flag-token');
    expect(settings.tokenSource).toBe('flag');
  });
});

describe('tokenFingerprint', () => {
  it('says so when there is no token', () => {
    expect(tokenFingerprint(undefined)).toBe('not set');
    expect(tokenFingerprint('')).toBe('not set');
  });

  it('distinguishes two tokens', () => {
    expect(tokenFingerprint('token-one')).not.toBe(tokenFingerprint('token-two'));
  });

  it('is stable for the same token', () => {
    expect(tokenFingerprint('same-token')).toBe(tokenFingerprint('same-token'));
  });

  it('does not contain the whole token', () => {
    const secret = 'super-secret-token-value';

    expect(tokenFingerprint(secret)).not.toContain(secret);
  });
});

describe('maskToken', () => {
  it('says so when there is no token', () => {
    expect(maskToken(undefined)).toBe('not set');
  });

  it('hides a short token entirely', () => {
    // A short token is more likely to be the whole secret than a tail of one.
    expect(maskToken('abc123')).toBe('********');
  });

  it('keeps only the last four characters of a long one', () => {
    const masked = maskToken('super-secret-token-value');

    expect(masked.endsWith('alue')).toBe(true);
    expect(masked).not.toContain('super');
  });
});
