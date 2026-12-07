import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { aiConfigSchema, MockPukuClient } from '@lablens/ai';
import { createAiService, type AiService } from '../ai/service.js';
import { LabRepository } from '../db/repository.js';
import { nginxContainerLab } from '../db/seed-labs.js';
import { ReportService, buildLearnedPrompt } from './service.js';
import type { Event } from '@lablens/shared';

/**
 * The report service.
 *
 * The service's contract is that a report only ever says what the session
 * contains. These tests cover the three ways that can go wrong — a report
 * built from the wrong data, a model that invents something, and an AI
 * permission that is not honoured — and the one way it can be absent: a
 * session with no AI at all still gets a report.
 */

const aiConfig = aiConfigSchema.parse({
  apiKey: 'test-key',
  routing: { learned_reflection: 'puku-2.8' },
});

/** Builds an AI service over a mock client. */
function buildAi(mock: MockPukuClient): AiService {
  const client = {
    chat: (request: Parameters<MockPukuClient['chat']>[0]) => mock.chat(request),
    modelCode: (label: string) => `provider/${label}`,
    timeoutFor: () => 60_000,
    pricing: { get: () => null },
    config: aiConfig,
  };

  return createAiService({
    config: aiConfig,
    client: client as never,
  });
}

/** The commands a student ran in the sample lab. */
const sampleEvents: Event[] = [
  {
    id: 'event-1',
    sessionId: 'session-1',
    seq: 1,
    type: 'command',
    timestamp: '2025-01-01T00:00:01.000Z',
    payload: { kind: 'command', command: 'docker --version' },
  },
  {
    id: 'event-2',
    sessionId: 'session-1',
    seq: 2,
    type: 'output',
    timestamp: '2025-01-01T00:00:02.000Z',
    payload: { kind: 'output', text: 'Docker version 24.0.0, build abc1234', stream: 'stdout' },
  },
  {
    id: 'event-3',
    sessionId: 'session-1',
    seq: 3,
    type: 'exit',
    timestamp: '2025-01-01T00:00:03.000Z',
    payload: { kind: 'exit', exitCode: 0, signal: null },
  },
] as unknown as Event[];

let repository: LabRepository;

beforeEach(() => {
  repository = new LabRepository(':memory:');
  repository.upsertLab(nginxContainerLab);
  repository.upsertSession({
    id: 'session-1',
    studentId: 'student-1',
    labId: nginxContainerLab.id,
    startedAt: '2025-01-01T00:00:00.000Z',
    endedAt: '2025-01-01T00:05:00.000Z',
    os: 'linux',
    shell: 'bash',
  });
  for (const event of sampleEvents) {
    repository.appendEvent(event);
  }
});

afterEach(() => {
  repository.close();
});

describe('ReportService — a report with no AI', () => {
  it('still produces a report', async () => {
    const mock = new MockPukuClient({ responses: {} });
    const service = new ReportService(repository, buildAi(mock));

    const result = await service.generate({ sessionId: 'session-1', aiAllowed: false });

    expect(result.document.steps.length).toBeGreaterThan(0);
    expect(result.markdown).toContain('# ');
    expect(result.markdown).toContain('## Steps');
  });

  it('explains that there is no reflection', async () => {
    const mock = new MockPukuClient({ responses: {} });
    const service = new ReportService(repository, buildAi(mock));

    const result = await service.generate({ sessionId: 'session-1', aiAllowed: false });

    expect(result.document.learned.text).toBe('');
    expect(result.document.learned.writtenByAi).toBe(false);
    expect(result.document.learned.reason).toContain('AI assistance turned off');
  });

  it('does not call the model at all', async () => {
    const mock = new MockPukuClient({ responses: {} });
    const service = new ReportService(repository, buildAi(mock));

    await service.generate({ sessionId: 'session-1', aiAllowed: false });

    expect(mock.calls).toHaveLength(0);
  });
});

describe('ReportService — a report with AI', () => {
  it('includes the reflection the model wrote', async () => {
    const mock = new MockPukuClient({
      responses: {
        'provider/puku-2.8': {
          content: '{"text":"I learned how to check the Docker version before building."}',
        },
      },
    });
    const service = new ReportService(repository, buildAi(mock));

    const result = await service.generate({ sessionId: 'session-1', aiAllowed: true });

    expect(result.document.learned.text).toContain('check the Docker version');
    expect(result.document.learned.writtenByAi).toBe(true);
  });

  it('survives a model failure without losing the report', async () => {
    const mock = new MockPukuClient({ responses: {} });
    const service = new ReportService(repository, buildAi(mock));

    const result = await service.generate({ sessionId: 'session-1', aiAllowed: true });

    expect(result.document.learned.text).toBe('');
    expect(result.document.learned.writtenByAi).toBe(false);
    expect(result.document.learned.reason).toContain('could not be written');
    expect(result.markdown).toContain('## Steps');
  });

  it('drops a command the model invented', async () => {
    const mock = new MockPukuClient({
      responses: {
        'provider/puku-2.8': {
          content: '{"text":"I ran `docker system prune -a --force` and it cleared the disk."}',
        },
      },
    });
    const service = new ReportService(repository, buildAi(mock));

    const result = await service.generate({ sessionId: 'session-1', aiAllowed: true });

    expect(result.markdown).not.toContain('docker system prune');
    expect(result.verificationPassed).toBe(false);
  });
});

describe('ReportService — persistence', () => {
  it('stores the report so it can be fetched again', async () => {
    const mock = new MockPukuClient({ responses: {} });
    const service = new ReportService(repository, buildAi(mock));

    await service.generate({ sessionId: 'session-1', aiAllowed: false });

    const stored = repository.getReportDocument('session-1');
    expect(stored).not.toBeNull();
    expect(stored?.markdown).toContain('## Steps');
    expect(stored?.sessionId).toBe('session-1');
  });

  it('replaces the report when it is generated again', async () => {
    const mock = new MockPukuClient({ responses: {} });
    const service = new ReportService(repository, buildAi(mock));

    await service.generate({ sessionId: 'session-1', aiAllowed: false });
    await service.generate({ sessionId: 'session-1', aiAllowed: false });

    const stored = repository.getReportDocument('session-1');
    expect(stored).not.toBeNull();
    expect(repository.listReportDocumentSessionIds()).toEqual(['session-1']);
  });
});

describe('ReportService — a session that does not exist', () => {
  it('throws rather than producing an empty report', async () => {
    const mock = new MockPukuClient({ responses: {} });
    const service = new ReportService(repository, buildAi(mock));

    await expect(service.generate({ sessionId: 'nope', aiAllowed: false })).rejects.toThrow(
      /was not found/,
    );
  });
});

describe('buildLearnedPrompt — what the model is shown', () => {
  it('includes the commands the student ran', () => {
    const prompt = buildLearnedPrompt({
      session: {
        id: 'session-1',
        studentId: 'student-1',
        labId: 'lab-1',
        startedAt: '2025-01-01T00:00:00.000Z',
        endedAt: null,
        os: 'linux',
        shell: 'bash',
      },
      lab: nginxContainerLab,
      events: sampleEvents,
      annotations: [],
      stepCommands: {},
      stepDurations: {},
      stepOutcomes: {},
      drift: { progressPercent: 0, firstDivergence: null, detours: [] },
      aiSummary: null,
    });

    expect(prompt).toContain('docker --version');
    expect(prompt).toContain(nginxContainerLab.title);
  });

  it('does not include the raw output, only the commands', () => {
    const prompt = buildLearnedPrompt({
      session: {
        id: 'session-1',
        studentId: 'student-1',
        labId: 'lab-1',
        startedAt: '2025-01-01T00:00:00.000Z',
        endedAt: null,
        os: 'linux',
        shell: 'bash',
      },
      lab: nginxContainerLab,
      events: sampleEvents,
      annotations: [],
      stepCommands: {},
      stepDurations: {},
      stepOutcomes: {},
      drift: { progressPercent: 0, firstDivergence: null, detours: [] },
      aiSummary: null,
    });

    expect(prompt).not.toContain('Docker version 24.0.0');
  });
});
