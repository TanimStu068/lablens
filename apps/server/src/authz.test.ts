import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { idSchema, isSafePathSegment } from '@lablens/shared';
import { isValidStudentId } from './authz.js';

/**
 * Tests for the identifier and identity rules.
 *
 * These are the checks that keep a session id from becoming a path
 * component, and a student id from becoming anything but an opaque label.
 */

describe('idSchema', () => {
  it('accepts the identifiers the system generates', () => {
    for (const value of [
      'session-1',
      'deploy-container-behind-nginx',
      'evt-session-1-2',
      'a',
      'A.b_c-d',
      '0',
    ]) {
      expect(idSchema.safeParse(value).success, value).toBe(true);
    }
  });

  it('rejects an identifier carrying a path separator', () => {
    for (const value of ['session/1', 'a/b', 'dir\\file']) {
      expect(idSchema.safeParse(value).success, value).toBe(false);
    }
  });

  it('rejects a parent-directory segment', () => {
    for (const value of ['..', '../etc/passwd', '..\\windows']) {
      expect(idSchema.safeParse(value).success, value).toBe(false);
    }
  });

  it('rejects an identifier that starts with a dot', () => {
    // A leading dot would make the identifier a relative path segment.
    for (const value of ['.hidden', './x', '.']) {
      expect(idSchema.safeParse(value).success, value).toBe(false);
    }
  });

  it('rejects an identifier carrying a control character', () => {
    for (const value of ['a\u0000b', 'a\nb', 'a\tb']) {
      expect(idSchema.safeParse(value).success, value).toBe(false);
    }
  });

  it('rejects an identifier that is too long', () => {
    expect(idSchema.safeParse('a'.repeat(129)).success).toBe(false);
  });
});

describe('isSafePathSegment', () => {
  it('accepts a plain name', () => {
    expect(isSafePathSegment('report.pdf')).toBe(true);
    expect(isSafePathSegment('session-1')).toBe(true);
  });

  it('rejects the relative directory segments', () => {
    expect(isSafePathSegment('.')).toBe(false);
    expect(isSafePathSegment('..')).toBe(false);
  });

  it('rejects a name carrying a separator', () => {
    expect(isSafePathSegment('a/b')).toBe(false);
    expect(isSafePathSegment('..\\x')).toBe(false);
  });

  it('rejects a name that starts with a dot', () => {
    expect(isSafePathSegment('.env')).toBe(false);
  });
});

describe('isValidStudentId', () => {
  it('accepts an ordinary student id', () => {
    for (const value of ['ada', 'student-1', 's.lovelace_42']) {
      expect(isValidStudentId(value), value).toBe(true);
    }
  });

  it('rejects an empty or over-long id', () => {
    expect(isValidStudentId('')).toBe(false);
    expect(isValidStudentId('a'.repeat(129))).toBe(false);
  });

  it('rejects an id carrying a path separator', () => {
    for (const value of ['ada/../root', '../etc', 'a\\b']) {
      expect(isValidStudentId(value), value).toBe(false);
    }
  });

  it('rejects an id starting with a dot', () => {
    expect(isValidStudentId('.hidden')).toBe(false);
  });

  it('rejects an id with a space', () => {
    expect(isValidStudentId('ada lovelace')).toBe(false);
  });
});

describe('the session id used in a request path', () => {
  it('is refused by the id schema before it can reach the database', () => {
    // The route parses the id with a schema. A traversal attempt is a
    // validation error, not a lookup.
    const params = z.object({ id: idSchema });
    expect(params.safeParse({ id: '../../etc/passwd' }).success).toBe(false);
    expect(params.safeParse({ id: 'session-1' }).success).toBe(true);
  });
});
