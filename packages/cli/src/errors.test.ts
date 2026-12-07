import { describe, expect, it } from 'vitest';
import {
  UserFacingError,
  renderError,
  serverUnreachable,
  sessionNotFound,
  tokenMissing,
  tokenRejected,
} from './errors.js';

/**
 * The CLI's error messages.
 *
 * Every failure a user can cause should come with a message that says what
 * went wrong and what to do next. A stack trace is not an explanation.
 */

describe('renderError', () => {
  it('shows the hint on its own line', () => {
    const text = renderError(new UserFacingError('Something broke.', 'Try this instead.'));

    expect(text).toContain('Something broke.');
    expect(text).toContain('Try this instead.');
  });

  it('shows just the message when there is no hint', () => {
    expect(renderError(new UserFacingError('Something broke.'))).toBe('Something broke.');
  });

  it('passes an ordinary error through', () => {
    expect(renderError(new Error('plain failure'))).toBe('plain failure');
  });

  it('handles something that is not an error at all', () => {
    expect(renderError('a string')).toBe('a string');
  });

  it('lists the fields of a validation failure', () => {
    const error = Object.assign(new Error('Invalid input'), {
      issues: [{ path: ['serverUrl'], message: 'Must be a URL' }],
    });

    const text = renderError(error);

    expect(text).toContain('serverUrl');
    expect(text).toContain('Must be a URL');
  });
});

describe('the error constructors', () => {
  it('says how to start the server when it cannot be reached', () => {
    const error = serverUnreachable('http://127.0.0.1:4317', new Error('ECONNREFUSED'));

    expect(error.message).toContain('http://127.0.0.1:4317');
    expect(error.hint).toContain('pnpm dev');
  });

  it('says how to fix a rejected token', () => {
    const error = tokenRejected('http://127.0.0.1:4317', 401);

    expect(error.message).toContain('401');
    expect(error.hint).toContain('lablens init');
  });

  it('says how to supply a missing token', () => {
    expect(tokenMissing().hint).toContain('LABLENS_TOKEN');
  });

  it('says what to do about a session that does not exist', () => {
    const error = sessionNotFound('session-123', 'http://127.0.0.1:4317');

    expect(error.message).toContain('session-123');
    expect(error.hint).toContain('lablens doctor');
  });
});
