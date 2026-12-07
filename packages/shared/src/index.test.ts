import { describe, expect, it } from 'vitest';
import {
  createHello,
  helloSchema,
  clientEventSchema,
  serverEventSchema,
  serverHelloSchema,
} from './index.js';

describe('createHello', () => {
  it('produces a payload that satisfies the hello schema', () => {
    const hello = createHello('0.1.0');
    expect(helloSchema.parse(hello)).toEqual({
      package: '@lablens/shared',
      message: 'Hello from @lablens/shared',
      version: '0.1.0',
    });
  });

  it('rejects an empty version', () => {
    expect(() => createHello('')).toThrow();
  });
});

describe('event schemas', () => {
  it('accepts a valid client event', () => {
    expect(clientEventSchema.parse({ type: 'session.subscribe', sessionId: 'abc' })).toEqual({
      type: 'session.subscribe',
      sessionId: 'abc',
    });
  });

  it('rejects an unknown client event type', () => {
    const result = clientEventSchema.safeParse({ type: 'nope' });
    expect(result.success).toBe(false);
  });

  it('accepts a valid server event', () => {
    expect(serverEventSchema.parse({ type: 'error', message: 'boom' })).toEqual({
      type: 'error',
      message: 'boom',
    });
  });

  it('rejects a server event missing required fields', () => {
    const result = serverEventSchema.safeParse({ type: 'error' });
    expect(result.success).toBe(false);
  });
});

describe('serverHelloSchema', () => {
  it('accepts a server hello payload', () => {
    expect(
      serverHelloSchema.parse({
        package: '@lablens/server',
        message: 'Hello from @lablens/server',
        version: '0.1.0',
      }),
    ).toMatchObject({ package: '@lablens/server' });
  });

  it('rejects a payload from a different package', () => {
    const result = serverHelloSchema.safeParse({
      package: '@lablens/shared',
      message: 'x',
      version: '0.1.0',
    });
    expect(result.success).toBe(false);
  });
});
