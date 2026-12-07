import { describe, expect, it } from 'vitest';
import { analyzeDrift, computeProgress, extractCommands, type StepDrift } from './analyze.js';
import {
  divergedSession,
  emptySession,
  equivalentSession,
  outOfOrderSession,
  perfectSession,
  sampleLab,
  skippingSession,
  unsafeSession,
} from './fixtures.js';

/** Analyses a session against the sample lab. */
function analyze(events: Parameters<typeof analyzeDrift>[0]['events']) {
  return analyzeDrift({
    sessionId: 'session-1',
    lab: sampleLab,
    events,
  });
}

/** The status of one step. */
function statusOf(steps: readonly StepDrift[], stepId: string): string | undefined {
  return steps.find((step) => step.stepId === stepId)?.status;
}

describe('extractCommands', () => {
  it('takes only the command events, in order', () => {
    const commands = extractCommands(perfectSession);
    expect(commands).toHaveLength(5);
    expect(commands[0]).toContain('Dockerfile');
  });

  it('returns nothing for an empty session', () => {
    expect(extractCommands(emptySession)).toEqual([]);
  });
});

describe('analyzeDrift — a student who followed the reference', () => {
  const analysis = analyze(perfectSession);

  it('completes every step', () => {
    for (const step of analysis.steps) {
      expect(step.status).toBe('completed');
    }
  });

  it('reports full progress', () => {
    expect(analysis.progressPercent).toBe(100);
  });

  it('has no divergence', () => {
    expect(analysis.firstDivergence).toBeNull();
  });

  it('finds no unsafe actions', () => {
    expect(analysis.unsafeActions).toHaveLength(0);
    expect(analysis.safetySeverity).toBeNull();
  });

  it('says the student followed the reference', () => {
    expect(analysis.explanation).toContain('completed 5 of 5 steps');
  });
});

describe('analyzeDrift — a student who spelled everything differently', () => {
  const analysis = analyze(equivalentSession);

  it('completes every step, because the spelling does not matter', () => {
    for (const step of analysis.steps) {
      expect(step.status).toBe('completed');
    }
  });

  it('reports full progress', () => {
    expect(analysis.progressPercent).toBe(100);
  });

  it('has no divergence', () => {
    expect(analysis.firstDivergence).toBeNull();
  });
});

describe('analyzeDrift — a student who skipped a step', () => {
  const analysis = analyze(skippingSession);

  it('marks the skipped step as skipped', () => {
    expect(statusOf(analysis.steps, 'step-1-dockerfile')).toBe('skipped');
  });

  it('completes the steps the student did run', () => {
    expect(statusOf(analysis.steps, 'step-2-build')).toBe('completed');
    expect(statusOf(analysis.steps, 'step-3-run')).toBe('completed');
    expect(statusOf(analysis.steps, 'step-4-nginx')).toBe('completed');
    expect(statusOf(analysis.steps, 'step-5-verify')).toBe('completed');
  });

  it('reports the first divergence at the skipped step', () => {
    expect(analysis.firstDivergence?.stepId).toBe('step-1-dockerfile');
  });

  it('reports less than full progress', () => {
    expect(analysis.progressPercent).toBeLessThan(100);
    expect(analysis.progressPercent).toBeGreaterThan(0);
  });

  it('names the skipped step in the explanation', () => {
    expect(analysis.explanation).toContain('skipped');
    expect(analysis.explanation).toContain('Write a Dockerfile for the app');
  });
});

describe('analyzeDrift — a student who worked out of order', () => {
  const analysis = analyze(outOfOrderSession);

  it('marks the step that was done late as out of order', () => {
    expect(statusOf(analysis.steps, 'step-4-nginx')).toBe('out_of_order');
  });

  it('still marks the first step as completed', () => {
    expect(statusOf(analysis.steps, 'step-1-dockerfile')).toBe('completed');
  });

  it('reports progress below full but above the skipped case', () => {
    expect(analysis.progressPercent).toBeLessThan(100);
    expect(analysis.progressPercent).toBeGreaterThan(0);
  });

  it('points at the step that was out of order', () => {
    expect(analysis.firstDivergence?.stepId).not.toBeNull();
  });
});

describe('analyzeDrift — a student who went off track', () => {
  const analysis = analyze(divergedSession);

  it('still completes the steps they got right', () => {
    expect(statusOf(analysis.steps, 'step-1-dockerfile')).toBe('completed');
    expect(statusOf(analysis.steps, 'step-2-build')).toBe('completed');
  });

  it('records the first divergence', () => {
    expect(analysis.firstDivergence).not.toBeNull();
  });

  it('does not treat the detour as a completed step', () => {
    const statuses = analysis.steps.map((step) => step.status);
    expect(statuses).not.toContain('skipped');
  });

  it('reports less than full progress', () => {
    expect(analysis.progressPercent).toBeLessThan(100);
  });
});

describe('analyzeDrift — unsafe actions', () => {
  const analysis = analyze(unsafeSession);

  it('finds every unsafe command', () => {
    expect(analysis.unsafeActions).toHaveLength(3);
  });

  it('flags the recursive delete as critical', () => {
    const delete_ = analysis.unsafeActions.find(
      (action) => action.ruleId === 'recursive_delete_outside_workdir',
    );
    expect(delete_?.severity).toBe('critical');
  });

  it('flags the world-writable permissions', () => {
    expect(
      analysis.unsafeActions.some((action) => action.ruleId === 'world_writable_permissions'),
    ).toBe(true);
  });

  it('flags the script piped into a shell', () => {
    expect(analysis.unsafeActions.some((action) => action.ruleId === 'pipe_to_shell')).toBe(true);
  });

  it('reports the worst severity', () => {
    expect(analysis.safetySeverity).toBe('critical');
  });

  it('orders the most severe action first', () => {
    expect(analysis.unsafeActions[0]?.severity).toBe('critical');
  });
});

describe('analyzeDrift — an empty session', () => {
  const analysis = analyze(emptySession);

  it('completes nothing', () => {
    for (const step of analysis.steps) {
      expect(step.status).toBe('skipped');
    }
  });

  it('reports zero progress', () => {
    expect(analysis.progressPercent).toBe(0);
  });

  it('has no divergence', () => {
    expect(analysis.firstDivergence).toBeNull();
  });
});

describe('computeProgress', () => {
  it('is zero when there are no steps', () => {
    expect(computeProgress([])).toBe(0);
  });

  it('is one hundred when every step is complete', () => {
    const steps: StepDrift[] = [
      {
        stepId: 'a',
        stepTitle: 'A',
        stepIndex: 0,
        status: 'completed',
        score: 1,
        referenceCommands: [],
        matchedCommands: [],
        explanation: '',
      },
      {
        stepId: 'b',
        stepTitle: 'B',
        stepIndex: 1,
        status: 'completed',
        score: 1,
        referenceCommands: [],
        matchedCommands: [],
        explanation: '',
      },
    ];

    expect(computeProgress(steps)).toBe(100);
  });

  it('gives partial credit for a diverged step', () => {
    const steps: StepDrift[] = [
      {
        stepId: 'a',
        stepTitle: 'A',
        stepIndex: 0,
        status: 'completed',
        score: 1,
        referenceCommands: [],
        matchedCommands: [],
        explanation: '',
      },
      {
        stepId: 'b',
        stepTitle: 'B',
        stepIndex: 1,
        status: 'diverged',
        score: 0.5,
        referenceCommands: [],
        matchedCommands: [],
        explanation: '',
      },
    ];

    expect(computeProgress(steps)).toBe(75);
  });

  it('gives partial credit for an out-of-order step', () => {
    const steps: StepDrift[] = [
      {
        stepId: 'a',
        stepTitle: 'A',
        stepIndex: 0,
        status: 'out_of_order',
        score: 1,
        referenceCommands: [],
        matchedCommands: [],
        explanation: '',
      },
      {
        stepId: 'b',
        stepTitle: 'B',
        stepIndex: 1,
        status: 'completed',
        score: 1,
        referenceCommands: [],
        matchedCommands: [],
        explanation: '',
      },
    ];

    expect(computeProgress(steps)).toBe(87.5);
  });
});

describe('analyzeDrift — the model explanation', () => {
  it('uses the model explanation when one is given', () => {
    const analysis = analyzeDrift({
      sessionId: 'session-1',
      lab: sampleLab,
      events: skippingSession,
      explanation: { message: 'The Dockerfile was never written.', nextStep: 'Write it first.' },
    });

    expect(analysis.explanation).toContain('The Dockerfile was never written.');
    expect(analysis.explanation).toContain('Write it first.');
  });

  it('falls back to a mechanical explanation when there is none', () => {
    const analysis = analyzeDrift({
      sessionId: 'session-1',
      lab: sampleLab,
      events: skippingSession,
      explanation: null,
    });

    expect(analysis.explanation.length).toBeGreaterThan(0);
    expect(analysis.explanation).toContain('steps');
  });
});
