import { describe, expect, it } from 'vitest';
import {
  CONSENT_TEXT,
  CONSENT_VERSION,
  consentFilePath,
  consentRecordSchema,
  isConsentCurrent,
} from './consent.js';

/**
 * Consent.
 *
 * The rules are small but they are the whole of the promise the tool makes
 * to the student, so they are pinned here: a record from an older version
 * of the terms does not count, and the terms have to say what leaves the
 * machine.
 */

describe('consentRecordSchema', () => {
  it('accepts a granted record', () => {
    const record = {
      kind: 'ai-upload',
      decision: 'granted',
      version: CONSENT_VERSION,
      decidedAt: '2024-03-17T14:28:03.000Z',
    };

    expect(consentRecordSchema.parse(record)).toEqual(record);
  });

  it('rejects a record with no version', () => {
    const result = consentRecordSchema.safeParse({
      kind: 'ai-upload',
      decision: 'granted',
      decidedAt: '2024-03-17T14:28:03.000Z',
    });

    expect(result.success).toBe(false);
  });

  it('rejects a decision that is not granted or declined', () => {
    const result = consentRecordSchema.safeParse({
      kind: 'ai-upload',
      decision: 'maybe',
      version: CONSENT_VERSION,
      decidedAt: '2024-03-17T14:28:03.000Z',
    });

    expect(result.success).toBe(false);
  });
});

describe('isConsentCurrent', () => {
  it('is false when there is no record', () => {
    expect(isConsentCurrent(null)).toBe(false);
  });

  it('is true for a record at the current version', () => {
    expect(
      isConsentCurrent({
        kind: 'ai-upload',
        decision: 'granted',
        version: CONSENT_VERSION,
        decidedAt: '2024-03-17T14:28:03.000Z',
      }),
    ).toBe(true);
  });

  it('is false for a record at an older version', () => {
    expect(
      isConsentCurrent({
        kind: 'ai-upload',
        decision: 'granted',
        version: '0',
        decidedAt: '2024-03-17T14:28:03.000Z',
      }),
    ).toBe(false);
  });

  it('does not care whether the decision was granted or declined', () => {
    expect(
      isConsentCurrent({
        kind: 'ai-upload',
        decision: 'declined',
        version: CONSENT_VERSION,
        decidedAt: '2024-03-17T14:28:03.000Z',
      }),
    ).toBe(true);
  });
});

describe('consentFilePath', () => {
  it('lives under the user home directory', () => {
    expect(consentFilePath({ HOME: '/home/student' })).toBe(
      '/home/student/.config/lablens/consent.json',
    );
  });

  it('falls back to the Windows home variable', () => {
    expect(consentFilePath({ USERPROFILE: 'C:\\Users\\student' })).toBe(
      'C:\\Users\\student/.config/lablens/consent.json',
    );
  });
});

describe('CONSENT_TEXT', () => {
  it('says what leaves the machine', () => {
    expect(CONSENT_TEXT).toContain('commands you run');
  });

  it('says where it goes', () => {
    expect(CONSENT_TEXT).toContain('Puku AI API');
  });

  it('says that credentials are replaced before anything is sent', () => {
    expect(CONSENT_TEXT).toContain('[REDACTED:aws-key-1]');
  });

  it('says how to record without sending anything', () => {
    expect(CONSENT_TEXT).toContain('--no-ai');
  });
});
