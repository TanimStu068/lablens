import { describe, expect, it } from 'vitest';
import {
  defaultDetectors,
  isCredentialVariableName,
  isKnownBase64Payload,
  isPlausibleSecretValue,
  looksLikeEncodedFile,
  shannonEntropy,
  type Detector,
} from './detectors.js';

/**
 * The detectors, one behaviour at a time.
 *
 * The corpus test measures the suite as a whole. This file pins the
 * individual rules, so that a change to one detector cannot quietly move
 * the scorecard without someone noticing why.
 */

/** Runs every detector over a text and returns the kinds that fired. */
function kindsIn(text: string): string[] {
  const detectors = defaultDetectors({ entropyThreshold: 4.2, minEntropyLength: 24 });
  const found: string[] = [];

  for (const detector of detectors) {
    if (detector.find(text, []).length > 0) {
      found.push(detector.kind);
    }
  }

  return [...new Set(found)];
}

describe('shannonEntropy', () => {
  it('is zero for a single repeated character', () => {
    expect(shannonEntropy('aaaaaaaa')).toBe(0);
  });

  it('is higher for a random-looking string', () => {
    expect(shannonEntropy('Xq7Zp2Lm9Vt4Rb8Nk3Wc6Yh1Ds5Gf0Ja')).toBeGreaterThan(4);
  });

  it('is zero for an empty string', () => {
    expect(shannonEntropy('')).toBe(0);
  });
});

describe('isPlausibleSecretValue', () => {
  it('rejects the usual placeholders', () => {
    for (const value of [
      'changeme',
      'your-api-key-here',
      'password123',
      'placeholder',
      'example',
      'test',
      'none',
      'null',
    ]) {
      expect(isPlausibleSecretValue(value), value).toBe(false);
    }
  });

  it('rejects a value that is already a placeholder', () => {
    expect(isPlausibleSecretValue('[REDACTED:aws-access-key-1]')).toBe(false);
  });

  it('rejects a template', () => {
    expect(isPlausibleSecretValue('${PASSWORD}')).toBe(false);
    expect(isPlausibleSecretValue('{{secret}}')).toBe(false);
  });

  it('rejects an environment variable reference', () => {
    expect(isPlausibleSecretValue('$DB_PASSWORD')).toBe(false);
    expect(isPlausibleSecretValue('%PASSWORD%')).toBe(false);
  });

  it('rejects a URL without credentials', () => {
    expect(isPlausibleSecretValue('https://example.com/path')).toBe(false);
  });

  it('rejects a filesystem path', () => {
    expect(isPlausibleSecretValue('/etc/lablens/config.toml')).toBe(false);
  });

  it('rejects a bare number', () => {
    expect(isPlausibleSecretValue('12345678')).toBe(false);
  });

  it('rejects a short value', () => {
    expect(isPlausibleSecretValue('abc')).toBe(false);
  });

  it('accepts a real-looking credential', () => {
    expect(isPlausibleSecretValue('Th3R3alP4ssw0rd')).toBe(true);
    expect(isPlausibleSecretValue('8f4b2c1d9e7a6b5c4d3e2f1a0b9c8d7e6f')).toBe(true);
  });
});

describe('isCredentialVariableName', () => {
  it('accepts the names that hold a credential', () => {
    for (const name of [
      'DATABASE_PASSWORD',
      'DB_PASSWORD',
      'AWS_SECRET_ACCESS_KEY',
      'GITHUB_TOKEN',
      'CLIENT_SECRET',
      'API_KEY',
      'REDIS_PASSWORD',
      'PGPASSWORD',
    ]) {
      expect(isCredentialVariableName(name), name).toBe(true);
    }
  });

  it('rejects the names that hold ordinary configuration', () => {
    for (const name of [
      'PORT',
      'HOST',
      'LOG_LEVEL',
      'NODE_ENV',
      'DEBUG',
      'WORKERS',
      'VERBOSE',
      'LOGIN',
    ]) {
      expect(isCredentialVariableName(name), name).toBe(false);
    }
  });
});

describe('isKnownBase64Payload', () => {
  it('recognises the signature of a base64 PNG', () => {
    expect(isKnownBase64Payload('iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB')).toBe(true);
  });

  it('does not claim a key', () => {
    expect(isKnownBase64Payload('Xq7Zp2Lm9Vt4Rb8Nk3Wc6Yh1Ds5Gf0Ja2Pe7Ui4Ol8Qz1')).toBe(false);
  });
});

describe('looksLikeEncodedFile', () => {
  it('recognises a padded base64 payload', () => {
    expect(looksLikeEncodedFile('aGVsbG8gd29ybGQ=')).toBe(true);
  });

  it('does not claim an unpadded token', () => {
    expect(looksLikeEncodedFile('aGVsbG8gd29ybGQ')).toBe(false);
  });
});

describe('detector suite', () => {
  it('finds an AWS access key', () => {
    expect(kindsIn('export AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE')).toContain('aws-access-key');
  });

  it('finds a GitHub token', () => {
    expect(kindsIn('ghp_16C7e42F292c6912E7710c838347Ae178B4a')).toContain('github-token');
  });

  it('finds a PEM private key', () => {
    const text = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----';
    expect(kindsIn(text)).toContain('private-key');
  });

  it('finds a password in a URL', () => {
    expect(kindsIn('postgres://admin:hunter2@db.internal:5432/appdb')).toContain('url-credentials');
  });

  it('finds a password passed as a flag', () => {
    expect(kindsIn('mysql --password=Th3R3alP4ssw0rd')).toContain('password-flag');
  });

  it('finds a value in an environment file', () => {
    expect(kindsIn('DATABASE_PASSWORD=9f3c2b1a7e5d4c6b8a0f2e4d6c8b0a2f')).toContain('env-value');
  });

  it('does not fire on an ordinary command', () => {
    expect(kindsIn('docker ps -a --filter "status=exited"')).toEqual([]);
  });

  it('gives every detector a specificity', () => {
    const detectors: readonly Detector[] = defaultDetectors({
      entropyThreshold: 4.2,
      minEntropyLength: 24,
    });

    for (const detector of detectors) {
      expect(detector.specificity, detector.kind).toBeDefined();
    }
  });
});
