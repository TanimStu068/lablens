import { describe, expect, it } from 'vitest';
import { Redactor, redactText } from './masker.js';
import { isRedactionPlaceholder, placeholderFor } from './types.js';

/**
 * The masker's own behaviour.
 *
 * The corpus test measures whether the detectors find the right things. This
 * file measures what happens to what they find: the placeholders, the
 * mapping, and the guarantee that the same secret keeps the same name.
 */

describe('placeholderFor', () => {
  it('builds a placeholder from the kind and the index', () => {
    expect(placeholderFor('aws-access-key', 1)).toBe('[REDACTED:aws-access-key-1]');
  });

  it('recognises its own placeholders', () => {
    expect(isRedactionPlaceholder('[REDACTED:aws-access-key-1]')).toBe(true);
    expect(isRedactionPlaceholder('[REDACTED]')).toBe(false);
    expect(isRedactionPlaceholder('hello')).toBe(false);
  });
});

describe('Redactor', () => {
  it('replaces a secret with a placeholder', () => {
    const result = redactText('key=AKIAIOSFODNN7EXAMPLE');

    expect(result.text).toBe('key=[REDACTED:aws-access-key-1]');
    expect(result.secrets).toHaveLength(1);
    expect(result.secrets[0]?.kind).toBe('aws-access-key');
  });

  it('gives the same secret the same placeholder everywhere it appears', () => {
    const result = redactText(
      'AKIAIOSFODNN7EXAMPLE and again AKIAIOSFODNN7EXAMPLE and again AKIAIOSFODNN7EXAMPLE',
    );

    expect(result.text).toBe(
      '[REDACTED:aws-access-key-1] and again [REDACTED:aws-access-key-1] and again [REDACTED:aws-access-key-1]',
    );
  });

  it('numbers different secrets of the same kind separately', () => {
    const result = redactText('AKIAIOSFODNN7EXAMPLE ASIAY34FZKBOKMUTVV7A');

    expect(result.text).toBe('[REDACTED:aws-access-key-1] [REDACTED:aws-access-key-2]');
  });

  it('numbers different kinds separately', () => {
    const result = redactText('AKIAIOSFODNN7EXAMPLE ghp_16C7e42F292c6912E7710c838347Ae178B4a');

    expect(result.text).toContain('[REDACTED:aws-access-key-1]');
    expect(result.text).toContain('[REDACTED:github-token-1]');
  });

  it('keeps the placeholder stable across separate calls', () => {
    const redactor = new Redactor();

    const first = redactor.redact('AKIAIOSFODNN7EXAMPLE');
    const second = redactor.redact('AKIAIOSFODNN7EXAMPLE');

    expect(first.text).toBe(second.text);
    expect(redactor.secretCount).toBe(1);
  });

  it('builds a mapping from the secret to its placeholder', () => {
    const result = redactText('key=AKIAIOSFODNN7EXAMPLE');

    expect(result.map.entries['AKIAIOSFODNN7EXAMPLE']).toBe('[REDACTED:aws-access-key-1]');
    expect(result.map.counts['aws-access-key']).toBe(1);
  });

  it('does not put the secret back into the redacted text', () => {
    const secret = 'AKIAIOSFODNN7EXAMPLE';
    const result = redactText(`key=${secret}`);

    expect(result.text).not.toContain(secret);
  });

  it('leaves text with no secrets alone', () => {
    const result = redactText('ls -la && docker ps -a');

    expect(result.text).toBe('ls -la && docker ps -a');
    expect(result.secrets).toHaveLength(0);
  });

  it('leaves an already-redacted text alone', () => {
    const once = redactText('key=AKIAIOSFODNN7EXAMPLE');
    const twice = redactText(once.text);

    expect(twice.text).toBe(once.text);
    expect(twice.secrets).toHaveLength(0);
  });

  it('forgets its secrets on reset', () => {
    const redactor = new Redactor();
    redactor.redact('AKIAIOSFODNN7EXAMPLE');

    expect(redactor.secretCount).toBe(1);

    redactor.reset();

    expect(redactor.secretCount).toBe(0);
    expect(redactor.redact('AKIAIOSFODNN7EXAMPLE').text).toBe('[REDACTED:aws-access-key-1]');
  });

  it('can be told not to run the entropy detector', () => {
    const text = 'the token is 7Kf3Nq8Pw2Zx5Vb9Lc4Md7Rg1Tj6Yh0Qs3Wu8Eo1Ai5Np2 here';

    expect(redactText(text).secrets.length).toBeGreaterThan(0);
    expect(redactText(text, { detectHighEntropy: false }).secrets).toHaveLength(0);
  });
});

describe('redactDeep', () => {
  it('redacts the strings in a structure and leaves the structure intact', () => {
    const redactor = new Redactor();

    const result = redactor.redactDeep({
      command: 'curl -H "Authorization: Bearer 8f4b2c1d9e7a6b5c4d3e2f1a0b9c8d7e6f"',
      nested: { list: ['AKIAIOSFODNN7EXAMPLE', 42, true] },
    });

    expect(result.command).not.toContain('8f4b2c1d9e7a6b5c4d3e2f1a0b9c8d7e6f');
    expect(result.nested.list[0]).toBe('[REDACTED:aws-access-key-1]');
    expect(result.nested.list[1]).toBe(42);
    expect(result.nested.list[2]).toBe(true);
  });

  it('redacts an object key that is itself a secret', () => {
    const redactor = new Redactor();

    const result = redactor.redactDeep({ AKIAIOSFODNN7EXAMPLE: 'value' });

    expect(Object.keys(result)).toEqual(['[REDACTED:aws-access-key-1]']);
  });
});
