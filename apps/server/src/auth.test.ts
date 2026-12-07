import { describe, expect, it } from 'vitest';
import { extractBearerToken, extractQueryToken, safeEquals, verifyToken } from './auth.js';

const config = {
  studentToken: 'student-secret',
  instructorToken: 'instructor-secret',
};

describe('extractBearerToken', () => {
  it('extracts a bearer token', () => {
    expect(extractBearerToken('Bearer abc123')).toBe('abc123');
  });

  it('is case-insensitive about the scheme', () => {
    expect(extractBearerToken('bearer abc123')).toBe('abc123');
  });

  it('returns null when the header is missing', () => {
    expect(extractBearerToken(undefined)).toBeNull();
  });

  it('returns null for a non-bearer scheme', () => {
    expect(extractBearerToken('Basic abc123')).toBeNull();
  });

  it('returns null for an empty token', () => {
    expect(extractBearerToken('Bearer ')).toBeNull();
  });
});

describe('extractQueryToken', () => {
  it('extracts a token from the query string', () => {
    expect(extractQueryToken('/api/ws?token=abc123')).toBe('abc123');
  });

  it('returns null when there is no query string', () => {
    expect(extractQueryToken('/api/ws')).toBeNull();
  });

  it('returns null when the token parameter is absent', () => {
    expect(extractQueryToken('/api/ws?other=1')).toBeNull();
  });

  it('returns null for an empty token', () => {
    expect(extractQueryToken('/api/ws?token=')).toBeNull();
  });

  it('decodes percent-encoded values', () => {
    expect(extractQueryToken('/api/ws?token=a%20b')).toBe('a b');
  });
});

describe('safeEquals', () => {
  it('matches identical strings', () => {
    expect(safeEquals('abc', 'abc')).toBe(true);
  });

  it('rejects different strings', () => {
    expect(safeEquals('abc', 'abd')).toBe(false);
  });

  it('rejects strings of different lengths', () => {
    expect(safeEquals('abc', 'abcd')).toBe(false);
  });

  it('handles empty strings', () => {
    expect(safeEquals('', '')).toBe(true);
  });
});

describe('verifyToken', () => {
  it('resolves the student role', () => {
    expect(verifyToken('Bearer student-secret', config)).toEqual({ ok: true, role: 'student' });
  });

  it('resolves the instructor role', () => {
    expect(verifyToken('Bearer instructor-secret', config)).toEqual({
      ok: true,
      role: 'instructor',
    });
  });

  it('rejects a missing header with 401', () => {
    const result = verifyToken(undefined, config);
    expect(result).toMatchObject({ ok: false, statusCode: 401 });
  });

  it('rejects a wrong token with 401', () => {
    const result = verifyToken('Bearer nope', config);
    expect(result).toMatchObject({ ok: false, statusCode: 401 });
  });

  it('never includes the token in the error message', () => {
    const result = verifyToken('Bearer leaked-secret', config);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).not.toContain('leaked-secret');
    }
  });

  it('does not confuse the student token with the instructor token', () => {
    expect(verifyToken('Bearer student-secret', config).ok).toBe(true);
    expect(verifyToken('Bearer instructor-secret', config).ok).toBe(true);
    expect(verifyToken('Bearer student-secre', config).ok).toBe(false);
  });
});
