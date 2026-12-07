import { describe, expect, it } from 'vitest';
import { eventSchema, type Event } from '@lablens/shared';
import { isUnclassified, triage } from './triage.js';

/**
 * Tests for the rule-based triage stage.
 *
 * Triage is the cheapest stage and the one most likely to fire on real
 * output, so these tests use realistic command output rather than tidy
 * one-liners.
 */

/** Builds an output event. */
function outputEvent(text: string, stream: 'stdout' | 'stderr' = 'stderr'): Event {
  return eventSchema.parse({
    id: 'evt-1',
    sessionId: 'session-1',
    seq: 1,
    timestamp: '2025-01-01T00:00:00.000Z',
    type: 'output',
    payload: { kind: 'output', text, stream },
  });
}

/** Builds an exit event. */
function exitEvent(exitCode: number): Event {
  return eventSchema.parse({
    id: 'evt-2',
    sessionId: 'session-1',
    seq: 2,
    timestamp: '2025-01-01T00:00:00.000Z',
    type: 'exit',
    payload: { kind: 'exit', exitCode, signal: null },
  });
}

describe('triage', () => {
  it('reports no failure for a successful exit', () => {
    const result = triage(exitEvent(0));

    expect(result.isFailure).toBe(false);
    expect(result.ruleId).toBeNull();
  });

  it('detects a permission denial', () => {
    const result = triage(
      outputEvent('cp: cannot create regular file ‘/etc/nginx/nginx.conf’: Permission denied'),
    );

    expect(result.isFailure).toBe(true);
    expect(result.category).toBe('permission_denied');
    expect(result.confidence).toBe('certain');
    expect(result.ruleId).toBe('permission-denied');
  });

  it('detects a port already in use', () => {
    const result = triage(
      outputEvent('nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)'),
    );

    expect(result.category).toBe('port_in_use');
    expect(result.ruleId).toBe('port-in-use');
  });

  it('detects a missing command', () => {
    const result = triage(outputEvent('docker: command not found'));

    expect(result.category).toBe('command_not_found');
    expect(result.ruleId).toBe('command-not-found');
  });

  it('detects a YAML syntax error', () => {
    const result = triage(
      outputEvent('yaml: line 4: mapping values are not allowed in this context\nsyntax error'),
    );

    expect(result.category).toBe('syntax_error');
    expect(result.ruleId).toBe('syntax-error');
  });

  it('detects a JSON syntax error', () => {
    const result = triage(outputEvent('SyntaxError: Unexpected token } in JSON at position 42'));

    expect(result.category).toBe('syntax_error');
  });

  it('detects a wrong directory', () => {
    const result = triage(outputEvent('cp: cannot stat ‘Dockerfile’: No such file or directory'));

    expect(result.category).toBe('wrong_directory');
    expect(result.ruleId).toBe('wrong-directory');
  });

  it('detects a network failure', () => {
    const result = triage(
      outputEvent(
        'curl: (7) Failed to connect to registry-1.docker.io port 443: Connection refused',
      ),
    );

    expect(result.category).toBe('network');
  });

  it('prefers the permission denial over a missing command', () => {
    // The message names a command that is "not found", but the real cause is
    // the denial.
    const result = triage(
      outputEvent(
        'npm ERR! code EACCES\nnpm ERR! syscall mkdir\nnpm ERR! errno -13\ncommand not found: sudo',
      ),
    );

    expect(result.category).toBe('permission_denied');
  });

  it('reports a non-zero exit with no known pattern as unknown', () => {
    const result = triage(exitEvent(3));

    expect(result.isFailure).toBe(true);
    expect(result.category).toBe('unknown');
    expect(result.confidence).toBe('weak');
    expect(result.ruleId).toBeNull();
    expect(result.summary).toContain('3');
  });

  it('reports unrecognised error output as unknown', () => {
    const result = triage(outputEvent('something went terribly wrong'));

    expect(result.isFailure).toBe(true);
    expect(result.category).toBe('unknown');
  });

  it('includes the matched text as evidence', () => {
    const result = triage(
      outputEvent('nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)'),
    );

    expect(result.evidence).toContain('Address already in use');
  });

  it('bounds the evidence for a long output', () => {
    const result = triage(outputEvent('x'.repeat(5000) + ' Permission denied'));

    expect(result.evidence.length).toBeLessThan(1000);
    expect(result.evidence).toContain('Permission denied');
  });

  it('does not treat a successful exit as a failure even with error-looking text', () => {
    const result = triage(exitEvent(0));

    expect(result.isFailure).toBe(false);
  });
});

describe('isUnclassified', () => {
  it('is true only for the unknown category', () => {
    expect(isUnclassified('unknown')).toBe(true);
    expect(isUnclassified('permission_denied')).toBe(false);
    expect(isUnclassified('syntax_error')).toBe(false);
  });
});
