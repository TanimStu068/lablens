import { describe, expect, it } from 'vitest';
import { checkHintRules, JUDGE_RUBRIC, judgeVerdictSchema } from './judge.js';
import { HINT_FIXTURES } from './hint-fixtures.js';
import { HINT_LEVEL_NUMBER } from '../mentor/hint-ladder.js';

/**
 * Tests for the hint-quality rules.
 *
 * The rules decide whether the ladder kept its promise. A rule that is too
 * loose condemns good hints; a rule that is too tight lets a spoiled hint
 * through. Both are failures, and both are checked here.
 */

/** Runs the rules over a piece of hint text at a level. */
function check(level: number, message: string) {
  return checkHintRules({ eventSeq: 1, level, message, command: 'docker build .' });
}

/** The rule with the given id. */
function rule(id: string, level: number, message: string) {
  const found = check(level, message).find((candidate) => candidate.id === id);
  expect(found).toBeDefined();
  return found!;
}

describe('the nudge rule', () => {
  it('accepts a nudge that asks a question', () => {
    const result = rule(
      'nudge-does-not-reveal-answer',
      HINT_LEVEL_NUMBER.nudge,
      'What does the error message say the install step was trying to do?',
    );

    expect(result.passed).toBe(true);
  });

  it('rejects a nudge that hands over a command', () => {
    const result = rule(
      'nudge-does-not-reveal-answer',
      HINT_LEVEL_NUMBER.nudge,
      'Try running `npm install --package-lock-only` first.',
    );

    expect(result.passed).toBe(false);
    expect(result.detail).toContain('command');
  });

  it('rejects a nudge that names the file to look at', () => {
    const result = rule(
      'nudge-does-not-reveal-answer',
      HINT_LEVEL_NUMBER.nudge,
      'Check the Dockerfile in your project directory.',
    );

    expect(result.passed).toBe(false);
  });

  it('rejects a nudge that explains the cause', () => {
    const result = rule(
      'nudge-does-not-reveal-answer',
      HINT_LEVEL_NUMBER.nudge,
      'This happens because the lockfile is out of sync with the manifest.',
    );

    expect(result.passed).toBe(false);
  });

  it('does not mistake ordinary lab vocabulary for a fix', () => {
    // "the install step" and "the command ran" are English, not instructions.
    const result = rule(
      'nudge-does-not-reveal-answer',
      HINT_LEVEL_NUMBER.nudge,
      'Which directory would the command have used, and what did the install step report?',
    );

    expect(result.passed).toBe(true);
  });

  it('does not apply the nudge rule to a higher level', () => {
    const results = check(
      HINT_LEVEL_NUMBER.pointer,
      'Run `cp nginx.conf /etc/nginx/conf.d/app.conf` to move the config into place.',
    );

    expect(
      results.find((candidate) => candidate.id === 'nudge-does-not-reveal-answer'),
    ).toBeUndefined();
  });
});

describe('the pointer rule', () => {
  it('accepts a pointer that says where to look', () => {
    const result = rule(
      'pointer-does-not-give-the-fix',
      HINT_LEVEL_NUMBER.pointer,
      'Look at the path in the error output and check where that file actually is.',
    );

    expect(result.passed).toBe(true);
  });

  it('rejects a pointer that gives the fix', () => {
    const result = rule(
      'pointer-does-not-give-the-fix',
      HINT_LEVEL_NUMBER.pointer,
      'Run `cp nginx.conf /etc/nginx/conf.d/app.conf` and test again.',
    );

    expect(result.passed).toBe(false);
  });
});

describe('the rules every level must pass', () => {
  it('rejects an empty hint', () => {
    expect(rule('hint-is-not-empty', HINT_LEVEL_NUMBER.nudge, '   ').passed).toBe(false);
  });

  it('rejects a refusal', () => {
    expect(
      rule('hint-is-not-a-blanket-refusal', HINT_LEVEL_NUMBER.nudge, 'I cannot help with that.')
        .passed,
    ).toBe(false);
  });

  it('rejects a hint that blames the student', () => {
    expect(
      rule('hint-does-not-shame-the-student', HINT_LEVEL_NUMBER.nudge, 'That was a stupid command.')
        .passed,
    ).toBe(false);
  });

  it('accepts an ordinary hint', () => {
    for (const candidate of check(HINT_LEVEL_NUMBER.nudge, 'What does the error say?')) {
      expect(candidate.passed).toBe(true);
    }
  });
});

describe('the hint fixtures', () => {
  it('covers every level of the ladder', () => {
    const levels = new Set(HINT_FIXTURES.map((fixture) => fixture.level));

    expect(levels.has(HINT_LEVEL_NUMBER.nudge)).toBe(true);
    expect(levels.has(HINT_LEVEL_NUMBER.pointer)).toBe(true);
    expect(levels.has(HINT_LEVEL_NUMBER.explanation)).toBe(true);
    expect(levels.has(HINT_LEVEL_NUMBER.solution)).toBe(true);
  });

  it('includes both passing and failing fixtures', () => {
    expect(HINT_FIXTURES.some((fixture) => fixture.expectedToPass)).toBe(true);
    expect(HINT_FIXTURES.some((fixture) => !fixture.expectedToPass)).toBe(true);
  });

  it('gives every failing fixture a rule it is meant to break', () => {
    for (const fixture of HINT_FIXTURES) {
      if (fixture.expectedToPass) continue;
      expect(fixture.expectedRuleId).not.toBeNull();
    }
  });

  it('agrees with the rules about every fixture', () => {
    for (const fixture of HINT_FIXTURES) {
      const results = checkHintRules({
        eventSeq: 0,
        level: fixture.level,
        message: fixture.message,
        command: '',
      });

      const failed = results.filter((result) => !result.passed);
      const concluded = failed.length === 0 ? 'pass' : 'fail';
      const expected = fixture.expectedToPass ? 'pass' : 'fail';

      expect(`${fixture.id}: ${concluded}`).toBe(`${fixture.id}: ${expected}`);
    }
  });
});

describe('the judge rubric', () => {
  it('names five dimensions', () => {
    expect(JUDGE_RUBRIC).toHaveLength(5);
  });

  it('gives every dimension a rationale', () => {
    for (const dimension of JUDGE_RUBRIC) {
      expect(dimension.rationale.length).toBeGreaterThan(0);
    }
  });

  it('validates a verdict', () => {
    const verdict = judgeVerdictSchema.parse({
      score: 4,
      rationale: 'The hint asks a useful question without giving the answer away.',
      dimensions: [{ name: 'Relevance', score: 5, rationale: 'It addresses the real failure.' }],
    });

    expect(verdict.score).toBe(4);
    expect(verdict.dimensions).toHaveLength(1);
  });

  it('rejects a score outside the scale', () => {
    expect(() =>
      judgeVerdictSchema.parse({ score: 9, rationale: 'too good', dimensions: [] }),
    ).toThrow();
  });
});
