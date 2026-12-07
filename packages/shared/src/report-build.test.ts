import { describe, expect, it } from 'vitest';
import { buildReport, collectCommands, collectMistakes } from './report-build.js';
import { renderMarkdown } from './report-markdown.js';
import { renderHtml } from './report-html.js';
import type { ReportSource } from './report.js';
import type { Annotation, Event, Lab, Session } from './domain.js';

/**
 * Building and rendering a report.
 *
 * The tests are written around the guarantee the report makes: everything in
 * it comes from the log. A test that builds a report from a known log and
 * checks the output is the cheapest way to prove that.
 */

/** A session that ran for a minute. */
const session: Session = {
  id: 'session-1',
  studentId: 'student-1',
  labId: 'lab-1',
  startedAt: '2024-01-01T10:00:00.000Z',
  endedAt: '2024-01-01T10:01:00.000Z',
  os: 'linux',
  shell: 'bash',
};

/** A lab with two steps. */
const lab: Lab = {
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
    {
      id: 'step-2',
      title: 'Read the size',
      instructions: 'Note the size of the directory.',
      expectedCommands: [],
      checks: [],
    },
  ],
  referenceSolution: { commands: ['ls -la'], files: [], notes: '' },
};

/** The events of a session that ran one command successfully. */
function events(): Event[] {
  return [
    {
      id: 'event-1',
      sessionId: 'session-1',
      seq: 1,
      type: 'command',
      timestamp: '2024-01-01T10:00:10.000Z',
      payload: { kind: 'command', command: 'ls -la' },
    },
    {
      id: 'event-2',
      sessionId: 'session-1',
      seq: 2,
      type: 'output',
      timestamp: '2024-01-01T10:00:11.000Z',
      payload: {
        kind: 'output',
        text: 'total 12\ndrwxr-xr-x 3 root root 4096 .',
        stream: 'stdout',
      },
    },
    {
      id: 'event-3',
      sessionId: 'session-1',
      seq: 3,
      type: 'exit',
      timestamp: '2024-01-01T10:00:12.000Z',
      payload: { kind: 'exit', exitCode: 0, signal: null },
    },
  ];
}

/** The source a report is built from. */
function source(overrides: Partial<ReportSource> = {}): ReportSource {
  return {
    session,
    lab,
    events: events(),
    annotations: [],
    stepCommands: { 'step-1': [1], 'step-2': [] },
    stepDurations: { 'step-1': 2000 },
    stepOutcomes: { 'step-1': 'completed', 'step-2': 'not_attempted' },
    drift: { progressPercent: 50, firstDivergence: null, detours: [], alignmentScore: 0.5 },
    aiSummary: null,
    ...overrides,
  };
}

describe('collectCommands — pairing commands with their output', () => {
  it('attaches the output that follows a command', () => {
    const commands = collectCommands(events());

    expect(commands).toHaveLength(1);
    expect(commands[0]?.command).toBe('ls -la');
    expect(commands[0]?.output).toBe('total 12\ndrwxr-xr-x 3 root root 4096 .');
    expect(commands[0]?.exitCode).toBe(0);
  });

  it('leaves a command with no output alone', () => {
    const commands = collectCommands([
      {
        id: 'event-1',
        sessionId: 'session-1',
        seq: 1,
        type: 'command',
        timestamp: '2024-01-01T10:00:10.000Z',
        payload: { kind: 'command', command: 'pwd' },
      },
    ]);

    expect(commands[0]?.output).toBe('');
    expect(commands[0]?.exitCode).toBeNull();
  });
});

describe('collectMistakes — resolving a mistake against a later success', () => {
  it('finds a mistake that a later command resolved', () => {
    const annotation: Annotation = {
      id: 'annotation-1',
      sessionId: 'session-1',
      eventSeq: 1,
      kind: 'mistake',
      severity: 'medium',
      message: 'Ran the command in the wrong directory.',
      hintLevel: 0,
    };

    const log: Event[] = [
      ...events().slice(0, 1),
      {
        id: 'event-2',
        sessionId: 'session-1',
        seq: 2,
        type: 'exit',
        timestamp: '2024-01-01T10:00:11.000Z',
        payload: { kind: 'exit', exitCode: 1, signal: null },
      },
      {
        id: 'event-3',
        sessionId: 'session-1',
        seq: 3,
        type: 'command',
        timestamp: '2024-01-01T10:00:20.000Z',
        payload: { kind: 'command', command: 'cd /tmp && ls -la' },
      },
      {
        id: 'event-4',
        sessionId: 'session-1',
        seq: 4,
        type: 'exit',
        timestamp: '2024-01-01T10:00:21.000Z',
        payload: { kind: 'exit', exitCode: 0, signal: null },
      },
    ];

    const mistakes = collectMistakes([annotation], log);

    expect(mistakes).toHaveLength(1);
    expect(mistakes[0]?.message).toBe('Ran the command in the wrong directory.');
    expect(mistakes[0]?.resolution).toBe('cd /tmp && ls -la');
  });

  it('leaves the resolution empty when nothing succeeded afterwards', () => {
    const annotation: Annotation = {
      id: 'annotation-1',
      sessionId: 'session-1',
      eventSeq: 1,
      kind: 'mistake',
      severity: 'medium',
      message: 'Typo in the flag.',
      hintLevel: 0,
    };

    const mistakes = collectMistakes([annotation], events());

    expect(mistakes[0]?.resolution).toBeNull();
  });
});

describe('buildReport — assembling the report', () => {
  it('gives every step a section', () => {
    const document = buildReport({ source: source() });

    expect(document.steps).toHaveLength(2);
    expect(document.steps[0]?.title).toBe('List the directory');
    expect(document.steps[1]?.title).toBe('Read the size');
  });

  it('puts the commands of a step in that step', () => {
    const document = buildReport({ source: source() });

    expect(document.steps[0]?.commands).toHaveLength(1);
    expect(document.steps[0]?.commands[0]?.command).toBe('ls -la');
    expect(document.steps[1]?.commands).toHaveLength(0);
  });

  it('records the outcome of each step', () => {
    const document = buildReport({ source: source() });

    expect(document.steps[0]?.outcome).toBe('completed');
    expect(document.steps[1]?.outcome).toBe('not_attempted');
  });

  it('times the session from its start and end', () => {
    const document = buildReport({ source: source() });

    expect(document.totalDurationMs).toBe(60_000);
  });

  it('counts the completed steps in the result', () => {
    const document = buildReport({ source: source() });

    expect(document.result.completedSteps).toEqual(['step-1']);
    expect(document.result.failedSteps).toEqual(['step-2']);
    expect(document.result.status).toBe('failed');
  });

  it('has no learned section when none was written', () => {
    const document = buildReport({ source: source() });

    expect(document.learned.text).toBe('');
    expect(document.learned.writtenByAi).toBe(false);
    expect(document.learned.reason ?? '').toContain('was not requested');
  });

  it('keeps the learned section when one was written', () => {
    const document = buildReport({
      source: source(),
      learned: {
        text: 'I learned to read ls output.',
        writtenByAi: true,
        verified: true,
        reason: '',
      },
    });

    expect(document.learned.text).toBe('I learned to read ls output.');
    expect(document.learned.writtenByAi).toBe(true);
  });
});

describe('renderMarkdown — the report as Markdown', () => {
  it('starts with the title', () => {
    const markdown = renderMarkdown({ document: buildReport({ source: source() }) });

    expect(markdown.startsWith('# ')).toBe(true);
    expect(markdown).toContain('Reading a log');
  });

  it('includes the objective', () => {
    const markdown = renderMarkdown({ document: buildReport({ source: source() }) });

    expect(markdown).toContain('## Objective');
    expect(markdown).toContain('Learn to read the output of a command.');
  });

  it('includes the commands that were run', () => {
    const markdown = renderMarkdown({ document: buildReport({ source: source() }) });

    expect(markdown).toContain('```bash');
    expect(markdown).toContain('ls -la');
  });

  it('includes the output that was produced', () => {
    const markdown = renderMarkdown({ document: buildReport({ source: source() }) });

    expect(markdown).toContain('```output');
    expect(markdown).toContain('total 12');
  });

  it('includes a timeline', () => {
    const markdown = renderMarkdown({ document: buildReport({ source: source() }) });

    expect(markdown).toContain('## Timeline');
  });

  it('includes the time each step took', () => {
    const markdown = renderMarkdown({ document: buildReport({ source: source() }) });

    expect(markdown).toContain('**Time:**');
    expect(markdown).toContain('2 s');
  });

  it('includes the final result', () => {
    const markdown = renderMarkdown({ document: buildReport({ source: source() }) });

    expect(markdown).toContain('## Result');
    expect(markdown).toContain('**Status:**');
  });

  it('says so when a step had no commands', () => {
    const markdown = renderMarkdown({ document: buildReport({ source: source() }) });

    expect(markdown).toContain('_No commands were run for this step._');
  });

  it('explains why there is no learned section', () => {
    const markdown = renderMarkdown({ document: buildReport({ source: source() }) });

    expect(markdown).toContain('## What I learned');
    expect(markdown).toContain('was not requested');
  });
});

describe('renderHtml — the report as HTML', () => {
  it('produces a complete HTML document', () => {
    const html = renderHtml({ document: buildReport({ source: source() }) });

    expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(html).toContain('</html>');
  });

  it('escapes the content it renders', () => {
    const dangerous: ReportSource = source({
      lab: { ...lab, title: 'A <script>alert(1)</script> lab' },
    });

    const html = renderHtml({ document: buildReport({ source: dangerous }) });

    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('includes the print stylesheet', () => {
    const html = renderHtml({ document: buildReport({ source: source() }) });

    expect(html).toContain('@page');
    expect(html).toContain('print-color-adjust');
  });
});
