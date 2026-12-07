import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildReport, renderHtml } from '@lablens/shared';
import { renderPdf, findChrome } from './pdf.js';
import type { ReportSource } from '@lablens/shared';

/**
 * The PDF renderer.
 *
 * The PDF is produced by headless Chrome, so this test depends on a browser
 * being installed. When there is none, the test is skipped rather than
 * failed — a missing browser is an environment fact, not a bug in the
 * renderer — but the failure path is still checked, because that is the
 * path a server without Chrome takes.
 */

const source: ReportSource = {
  session: {
    id: 'session-1',
    studentId: 'student-1',
    labId: 'lab-1',
    startedAt: '2025-01-01T10:00:00.000Z',
    endedAt: '2025-01-01T10:05:00.000Z',
    os: 'linux',
    shell: 'bash',
  },
  lab: {
    id: 'lab-1',
    title: 'Reading a log',
    description: 'Learn to read the output of a command.',
    steps: [
      {
        id: 'step-1',
        title: 'List the directory',
        instructions: 'Run ls -la and read the output.',
        expectedCommands: [],
        checks: [],
      },
    ],
    referenceSolution: { commands: ['ls -la'], files: [], notes: '' },
  },
  events: [
    {
      id: 'event-1',
      sessionId: 'session-1',
      seq: 1,
      type: 'command',
      timestamp: '2025-01-01T10:00:01.000Z',
      payload: { kind: 'command', command: 'ls -la' },
    },
    {
      id: 'event-2',
      sessionId: 'session-1',
      seq: 2,
      type: 'output',
      timestamp: '2025-01-01T10:00:02.000Z',
      payload: {
        kind: 'output',
        text: 'total 12\ndrwxr-xr-x 3 root root 4096 .',
        stream: 'stdout',
      },
    },
  ],
  annotations: [],
  stepCommands: { 'step-1': [1] },
  stepDurations: { 'step-1': 1000 },
  stepOutcomes: { 'step-1': 'completed' },
  drift: { progressPercent: 100, firstDivergence: null, detours: [] },
  aiSummary: null,
};

describe('renderPdf — the report as a PDF', () => {
  it('produces a valid PDF when Chrome is available', async () => {
    const chrome = await findChrome();
    if (chrome === null) {
      // No browser on this machine. The renderer reports that clearly
      // rather than failing obscurely.
      await expect(
        renderPdf({ html: '<html></html>', outputPath: '/tmp/lablens-no-chrome.pdf' }),
      ).rejects.toThrow(/No Chrome executable/);
      return;
    }

    const directory = await mkdtemp(join(tmpdir(), 'lablens-pdf-test-'));
    const outputPath = join(directory, 'report.pdf');

    try {
      const html = renderHtml({ document: buildReport({ source }) });
      await renderPdf({ html, outputPath, chromePath: chrome });

      const bytes = await readFile(outputPath);

      // A PDF starts with "%PDF-" and ends with "%%EOF".
      expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
      expect(bytes.length).toBeGreaterThan(1000);
      expect(
        bytes
          .subarray(bytes.length - 6)
          .toString()
          .trim(),
      ).toContain('%%EOF');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    // Chrome has to start, load, and render. That is comfortably under five
    // seconds on a warm machine, but a cold CI runner — with a browser that
    // has never been launched — can take longer. The renderer is not what is
    // being tested here, so the default timeout would fail the test for the
    // speed of the machine rather than the correctness of the code.
  }, 60_000);

  it('reports a clear error when Chrome is missing', async () => {
    await expect(
      renderPdf({
        html: '<html></html>',
        outputPath: '/tmp/lablens-no-chrome.pdf',
        chromePath: '/nonexistent/chrome',
      }),
    ).rejects.toThrow();
  });
});
