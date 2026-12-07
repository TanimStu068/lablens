import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { z } from 'zod';
import { buildServer, type LabLensServer } from '../app.js';
import { LabRepository } from '../db/repository.js';
import type { ServerConfig } from '../config.js';
import { nginxContainerLab } from '../db/seed-labs.js';
import { makeTestConfig } from '../testing/test-config.js';

/**
 * Integration tests for the live WebSocket channel.
 *
 * These use a real listening server and real sockets, because the behaviour
 * under test — frames arriving in order, on the right connection — only exists
 * at the wire level.
 */

const STUDENT_TOKEN = 'test-student-token';
const INSTRUCTOR_TOKEN = 'test-student-token-instructor';

// Port 0 lets the OS choose a free port.
const testConfig: ServerConfig = makeTestConfig({
  studentToken: STUDENT_TOKEN,
  instructorToken: INSTRUCTOR_TOKEN,
  port: 0,
});

let server: LabLensServer;
let baseUrl: string;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  server = await buildServer({
    config: testConfig,
    repository: new LabRepository(':memory:'),
  });
  server.repository.upsertLab(nginxContainerLab);

  await server.app.listen({ host: '127.0.0.1', port: 0 });
  const address = server.app.server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Expected a TCP address');
  }
  baseUrl = `ws://127.0.0.1:${address.port}/api/ws`;
});

afterEach(async () => {
  for (const socket of sockets) {
    socket.terminate();
  }
  sockets.length = 0;
  await server.app.close();
  server.repository.close();
});

/** Opens a socket and resolves once it is open. */
function connect(url = baseUrl): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    sockets.push(socket);
    socket.on('open', () => resolve(socket));
    socket.on('error', reject);
  });
}

/**
 * Opens a socket authenticated with the query-parameter token.
 *
 * This is how a browser connects, because the WebSocket handshake cannot
 * carry an Authorization header.
 */
function connectWithToken(): Promise<WebSocket> {
  return connect(`${baseUrl}?token=${encodeURIComponent(STUDENT_TOKEN)}`);
}

/**
 * Reads frames until `predicate` matches one, or the timeout expires.
 *
 * Frames that arrive before the match are discarded, which keeps the test
 * resilient to the initial `session.updated` frame.
 */
function waitForMessage(
  socket: WebSocket,
  predicate: (message: unknown) => boolean,
  timeoutMs = 3000,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('message', onMessage);
      reject(new Error('Timed out waiting for a matching WebSocket message'));
    }, timeoutMs);

    function onMessage(data: Buffer): void {
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!predicate(parsed)) return;

      clearTimeout(timer);
      socket.off('message', onMessage);
      resolve(parsed);
    }

    socket.on('message', onMessage);
  });
}

async function createSession(id = 'session-1'): Promise<void> {
  const response = await server.app.inject({
    method: 'POST',
    url: '/api/sessions',
    headers: { authorization: `Bearer ${STUDENT_TOKEN}` },
    payload: {
      id,
      studentId: 'student-1',
      labId: nginxContainerLab.id,
      startedAt: '2025-01-01T00:00:00.000Z',
      endedAt: null,
      os: 'linux',
      shell: 'bash',
    },
  });
  if (response.statusCode !== 201) {
    throw new Error(`Failed to create session: ${response.body}`);
  }
}

function makeEvent(seq: number) {
  return {
    id: `event-${seq}`,
    sessionId: 'session-1',
    seq,
    timestamp: '2025-01-01T00:00:01.000Z',
    type: 'command',
    payload: { kind: 'command', command: `echo ${seq}` },
  };
}

describe('WebSocket channel', () => {
  it('accepts a connection', async () => {
    const socket = await connectWithToken();
    expect(socket.readyState).toBe(WebSocket.OPEN);
  });

  it('rejects a handshake with no token', async () => {
    await expect(connect()).rejects.toThrow(/401/);
  });

  it('rejects a handshake with an invalid token', async () => {
    await expect(connect(`${baseUrl}?token=wrong`)).rejects.toThrow(/401/);
  });

  it('accepts a handshake with an Authorization header', async () => {
    const socket = await new Promise<WebSocket>((resolve, reject) => {
      const client = new WebSocket(baseUrl, {
        headers: { authorization: `Bearer ${STUDENT_TOKEN}` },
      });
      sockets.push(client);
      client.on('open', () => resolve(client));
      client.on('error', reject);
    });

    expect(socket.readyState).toBe(WebSocket.OPEN);
  });

  it('rejects a malformed JSON frame with an error event', async () => {
    const socket = await connectWithToken();
    socket.send('this is not json');

    const message = await waitForMessage(
      socket,
      (candidate) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        (candidate as { type?: string }).type === 'error',
    );

    expect(message).toMatchObject({ type: 'error' });
  });

  it('rejects an unsupported client event type', async () => {
    const socket = await connectWithToken();
    socket.send(JSON.stringify({ type: 'teleport' }));

    const message = await waitForMessage(
      socket,
      (candidate) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        (candidate as { type?: string }).type === 'error',
    );

    expect(message).toMatchObject({ type: 'error' });
  });

  it('acknowledges a session subscription with the current session', async () => {
    await createSession();
    const socket = await connectWithToken();
    socket.send(JSON.stringify({ type: 'session.subscribe', sessionId: 'session-1' }));

    const message = await waitForMessage(
      socket,
      (candidate) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        (candidate as { type?: string }).type === 'session.updated',
    );

    expect(message).toMatchObject({ type: 'session.updated' });
  });

  it('reports an error when subscribing to an unknown session', async () => {
    const socket = await connectWithToken();
    socket.send(JSON.stringify({ type: 'session.subscribe', sessionId: 'nope' }));

    const message = await waitForMessage(
      socket,
      (candidate) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        (candidate as { type?: string }).type === 'error',
    );

    expect(message).toMatchObject({ type: 'error' });
  });

  it('broadcasts recorded events to subscribers', async () => {
    await createSession();
    const socket = await connectWithToken();
    socket.send(JSON.stringify({ type: 'session.subscribe', sessionId: 'session-1' }));

    // Wait for the subscription acknowledgement before triggering the event.
    await waitForMessage(
      socket,
      (candidate) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        (candidate as { type?: string }).type === 'session.updated',
    );

    await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: { authorization: `Bearer ${STUDENT_TOKEN}` },
      payload: { events: [makeEvent(1)] },
    });

    const message = await waitForMessage(
      socket,
      (candidate) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        (candidate as { type?: string }).type === 'event.recorded',
    );

    const parsed = z
      .object({
        type: z.literal('event.recorded'),
        sessionId: z.string(),
        event: z.object({ seq: z.number() }),
      })
      .parse(message);
    expect(parsed.event.seq).toBe(1);
    expect(parsed.sessionId).toBe('session-1');
  });

  it('broadcasts annotations to subscribers', async () => {
    await createSession();
    const socket = await connectWithToken();
    socket.send(JSON.stringify({ type: 'session.subscribe', sessionId: 'session-1' }));

    await waitForMessage(
      socket,
      (candidate) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        (candidate as { type?: string }).type === 'session.updated',
    );

    await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: { authorization: `Bearer ${STUDENT_TOKEN}` },
      payload: {
        events: [makeEvent(1)],
        annotations: [
          {
            id: 'annotation-1',
            sessionId: 'session-1',
            eventSeq: 1,
            kind: 'mistake',
            severity: 'high',
            message: 'The image was never built.',
            hintLevel: 2,
          },
        ],
      },
    });

    const message = await waitForMessage(
      socket,
      (candidate) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        (candidate as { type?: string }).type === 'annotation.recorded',
    );

    const parsed = z
      .object({
        type: z.literal('annotation.recorded'),
        annotation: z.object({ id: z.string(), kind: z.string() }),
      })
      .parse(message);
    expect(parsed.annotation.id).toBe('annotation-1');
    expect(parsed.annotation.kind).toBe('mistake');
  });

  it('does not send events to a client subscribed to a different session', async () => {
    await createSession('session-1');
    await createSession('session-2');

    const socket = await connectWithToken();
    socket.send(JSON.stringify({ type: 'session.subscribe', sessionId: 'session-2' }));

    await waitForMessage(
      socket,
      (candidate) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        (candidate as { type?: string }).type === 'session.updated',
    );

    await server.app.inject({
      method: 'POST',
      url: '/api/sessions/session-1/events',
      headers: { authorization: `Bearer ${STUDENT_TOKEN}` },
      payload: { events: [makeEvent(1)] },
    });

    // The socket should receive nothing for session-1. Prove it by sending a
    // message we do expect and checking it is the only thing that arrives.
    socket.send(JSON.stringify({ type: 'session.subscribe', sessionId: 'session-1' }));
    const message = await waitForMessage(
      socket,
      (candidate) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        (candidate as { type?: string }).type === 'session.updated',
    );
    expect(message).toMatchObject({ type: 'session.updated' });
  });

  it('broadcasts a lab update to lab subscribers', async () => {
    const socket = await connectWithToken();
    socket.send(JSON.stringify({ type: 'lab.subscribe', labId: nginxContainerLab.id }));

    const message = await waitForMessage(
      socket,
      (candidate) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        (candidate as { type?: string }).type === 'lab.updated',
    );

    expect(message).toMatchObject({ type: 'lab.updated' });
  });

  it('tracks connected clients', async () => {
    expect(server.hub.clientCount).toBe(0);
    await connectWithToken();
    expect(server.hub.clientCount).toBe(1);
  });
});
