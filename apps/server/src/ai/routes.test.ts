import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { aiConfigSchema, InMemoryUsageStore, MockPukuClient } from '@lablens/ai';
import { buildServer, type LabLensServer } from '../app.js';
import { LabRepository } from '../db/repository.js';
import type { ServerConfig } from '../config.js';
import { nginxContainerLab } from '../db/seed-labs.js';
import { createAiService, type AiService } from './service.js';
import { makeTestConfig } from '../testing/test-config.js';

/**
 * Integration tests for the AI routes.
 *
 * The tests drive the routes with a mock client, so they assert the HTTP
 * contract — status codes, roles, and response shapes — without ever
 * contacting the provider.
 */

const STUDENT_TOKEN = 'student-token-for-tests';
const INSTRUCTOR_TOKEN = 'instructor-token-for-tests';

const testConfig: ServerConfig = makeTestConfig({
  studentToken: STUDENT_TOKEN,
  instructorToken: INSTRUCTOR_TOKEN,
  port: 4317,
});

const studentAuth = { authorization: `Bearer ${STUDENT_TOKEN}` };
const instructorAuth = { authorization: `Bearer ${INSTRUCTOR_TOKEN}` };

const aiConfig = aiConfigSchema.parse({
  apiKey: 'test-key',
  routing: { generate_hint: 'puku-2.8' },
});

/** Builds a service backed by a mock client. */
function buildAiService(mock: MockPukuClient, usageStore: InMemoryUsageStore): AiService {
  const client = {
    chat: (request: Parameters<MockPukuClient['chat']>[0]) => mock.chat(request),
    modelCode: (label: string) => (label === 'puku-2.8' ? 'puq/puku-ai-2.8' : label),
    timeoutFor: () => aiConfig.timeoutMs,
    pricing: { get: () => null },
    config: aiConfig,
  };

  return createAiService({
    config: aiConfig,
    usageStore,
    client: client as never,
  });
}

let server: LabLensServer;
let usageStore: InMemoryUsageStore;
let mock: MockPukuClient;

beforeEach(async () => {
  usageStore = new InMemoryUsageStore();
  mock = new MockPukuClient({
    responses: {
      'puq/puku-ai-2.8': {
        content:
          '{"hintLevel":2,"message":"Check the image tag.","suggestedCommand":"docker build -t app ."}',
      },
    },
  });

  const repository = new LabRepository(':memory:');
  repository.upsertLab(nginxContainerLab);

  server = await buildServer({
    config: testConfig,
    repository,
    ai: buildAiService(mock, usageStore),
  });
});

afterEach(async () => {
  await server.app.close();
  server.repository.close();
});

describe('GET /api/ai/status', () => {
  it('reports that the AI is enabled', async () => {
    const response = await server.app.inject({ method: 'GET', url: '/api/ai/status' });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ enabled: boolean }>().enabled).toBe(true);
  });

  it('is reachable without authentication', async () => {
    const response = await server.app.inject({ method: 'GET', url: '/api/ai/status' });
    expect(response.statusCode).toBe(200);
  });
});

describe('POST /api/ai/hint', () => {
  it('returns a hint for a known session', async () => {
    server.repository.upsertSession({
      id: 'session-1',
      studentId: 'student-1',
      labId: nginxContainerLab.id,
      startedAt: '2025-01-01T00:00:00.000Z',
      endedAt: null,
      os: 'linux',
      shell: 'bash',
    });

    const response = await server.app.inject({
      method: 'POST',
      url: '/api/ai/hint',
      headers: studentAuth,
      payload: { sessionId: 'session-1', question: 'docker build fails' },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<{
      sessionId: string;
      hint: { hintLevel: number; message: string };
      model: string;
      usedFallback: boolean;
    }>();
    expect(body.sessionId).toBe('session-1');
    expect(body.hint.hintLevel).toBe(2);
    expect(body.model).toBe('puku-2.8');
    expect(body.usedFallback).toBe(false);
  });

  it('requires authentication', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/ai/hint',
      payload: { sessionId: 'session-1', question: 'help' },
    });

    expect(response.statusCode).toBe(401);
  });

  it('returns 404 for an unknown session', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/ai/hint',
      headers: studentAuth,
      payload: { sessionId: 'missing', question: 'help' },
    });

    expect(response.statusCode).toBe(404);
  });

  it('rejects a malformed body', async () => {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/ai/hint',
      headers: studentAuth,
      payload: { sessionId: 'session-1' },
    });

    expect(response.statusCode).toBe(400);
  });

  it('records the usage of the call', async () => {
    server.repository.upsertSession({
      id: 'session-1',
      studentId: 'student-1',
      labId: nginxContainerLab.id,
      startedAt: '2025-01-01T00:00:00.000Z',
      endedAt: null,
      os: 'linux',
      shell: 'bash',
    });

    await server.app.inject({
      method: 'POST',
      url: '/api/ai/hint',
      headers: studentAuth,
      payload: { sessionId: 'session-1', question: 'help' },
    });

    expect(usageStore.list()).toHaveLength(1);
  });
});

describe('GET /api/ai/usage', () => {
  it('requires the instructor role', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/ai/usage',
      headers: studentAuth,
    });

    expect(response.statusCode).toBe(403);
  });

  it('returns the usage records and a summary for an instructor', async () => {
    const response = await server.app.inject({
      method: 'GET',
      url: '/api/ai/usage',
      headers: instructorAuth,
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<{ records: unknown[]; summary: { calls: number } }>();
    expect(Array.isArray(body.records)).toBe(true);
    expect(body.summary.calls).toBe(0);
  });

  it('reads the records written to the database', async () => {
    const repository = server.repository;
    const store = repository.usageStore();

    store.record({
      id: 'usage-1',
      timestamp: new Date().toISOString(),
      taskType: 'root_cause',
      modelLabel: 'opus-4.8',
      modelCode: 'anthropic/claude-opus-4.8',
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      latencyMs: 200,
      estimatedCostUsd: 0.002,
      attempts: 1,
      usedFallback: false,
      hadRepair: false,
      success: true,
      errorMessage: null,
    });

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/ai/usage',
      headers: instructorAuth,
    });

    const body = response.json<{ records: { id: string }[]; summary: { calls: number } }>();
    expect(body.records).toHaveLength(1);
    expect(body.records[0]?.id).toBe('usage-1');
    expect(body.summary.calls).toBe(1);
  });

  it('filters by task type', async () => {
    server.repository.usageStore().record({
      id: 'usage-1',
      timestamp: new Date().toISOString(),
      taskType: 'root_cause',
      modelLabel: 'opus-4.8',
      modelCode: 'm',
      inputTokens: 1,
      outputTokens: 1,
      totalTokens: 2,
      latencyMs: 1,
      estimatedCostUsd: null,
      attempts: 1,
      usedFallback: false,
      hadRepair: false,
      success: true,
      errorMessage: null,
    });

    const response = await server.app.inject({
      method: 'GET',
      url: '/api/ai/usage?taskType=write_report',
      headers: instructorAuth,
    });

    const body = response.json<{ records: unknown[] }>();
    expect(body.records).toHaveLength(0);
  });
});
