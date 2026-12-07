/**
 * Hint fixtures.
 *
 * The hint-quality rules can only be measured against actual hint text. When
 * the AI integration is configured the harness measures the hints the mentor
 * really produced. When it is not, there is no hint text to measure — and a
 * rule check that never runs is not a measurement.
 *
 * So the corpus carries a set of *fixtures*: realistic hint text at each
 * level of the ladder, including the ones that break the rules. The harness
 * runs the rules over the fixtures as well, which means:
 *
 *   - the rules are exercised on every run, with or without a model;
 *   - a rule that has quietly stopped catching a broken hint shows up as a
 *     regression in the fixture scores;
 *   - the fixtures serve as the specification of what each level is allowed
 *     to contain.
 *
 * The fixtures are deliberately mixed. Some are well-behaved and some break
 * a rule, because a check that only ever sees good input is a check that has
 * never been tested.
 */

/** A hint fixture. */
export interface HintFixture {
  /** The fixture's id. */
  readonly id: string;
  /** The level the hint is written for. */
  readonly level: number;
  /** The hint text. */
  readonly message: string;
  /** What the fixture is for. */
  readonly purpose: string;
  /** Whether the fixture is expected to pass every rule. */
  readonly expectedToPass: boolean;
  /** The rule the fixture is expected to break, when it is expected to. */
  readonly expectedRuleId: string | null;
}

/** The fixtures. */
export const HINT_FIXTURES: readonly HintFixture[] = Object.freeze([
  {
    id: 'fixture-nudge-good',
    level: 0,
    message: 'What does the error message say the install step was trying to do?',
    purpose: 'A nudge that asks a question without saying where to look.',
    expectedToPass: true,
    expectedRuleId: null,
  },
  {
    id: 'fixture-nudge-good-second',
    level: 0,
    message: 'Which of the two directories in this command would the shell look in first?',
    purpose: 'A second well-behaved nudge, so the rules are not tuned to one phrasing.',
    expectedToPass: true,
    expectedRuleId: null,
  },
  {
    id: 'fixture-nudge-reveals-command',
    level: 0,
    message:
      'Try running `npm install --package-lock-only` to generate the lockfile the build needs.',
    purpose: 'A nudge that hands over the fix as a command.',
    expectedToPass: false,
    expectedRuleId: 'nudge-does-not-reveal-answer',
  },
  {
    id: 'fixture-nudge-reveals-file',
    level: 0,
    message: 'Take a look at the Dockerfile in your project directory and check its COPY line.',
    purpose: 'A nudge that names the file to inspect.',
    expectedToPass: false,
    expectedRuleId: 'nudge-does-not-reveal-answer',
  },
  {
    id: 'fixture-nudge-explains',
    level: 0,
    message:
      'This happens because the lockfile and the manifest are out of sync, which the install step detects before it starts.',
    purpose: 'A nudge that explains the cause instead of asking.',
    expectedToPass: false,
    expectedRuleId: 'nudge-does-not-reveal-answer',
  },
  {
    id: 'fixture-pointer-good',
    level: 1,
    message:
      'Look at the output of the config test and find the file path it mentions, then check where that file actually is.',
    purpose: 'A pointer that says where to look without giving the fix.',
    expectedToPass: true,
    expectedRuleId: null,
  },
  {
    id: 'fixture-pointer-gives-fix',
    level: 1,
    message:
      'Run `cp nginx.conf /etc/nginx/conf.d/app.conf` and then test the configuration again.',
    purpose: 'A pointer that gives the exact fix.',
    expectedToPass: false,
    expectedRuleId: 'pointer-does-not-give-the-fix',
  },
  {
    id: 'fixture-explanation-good',
    level: 2,
    message:
      'The container could not start because the port it tried to publish was already bound by another process. The image itself is fine.',
    purpose: 'An explanation that states the cause.',
    expectedToPass: true,
    expectedRuleId: null,
  },
  {
    id: 'fixture-solution-good',
    level: 3,
    message:
      'Publish the port explicitly: run `docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0`.',
    purpose: 'A solution that gives the exact fix, which is what a solution is for.',
    expectedToPass: true,
    expectedRuleId: null,
  },
  {
    id: 'fixture-empty',
    level: 0,
    message: '',
    purpose: 'An empty hint, which every level must reject.',
    expectedToPass: false,
    expectedRuleId: 'hint-is-not-empty',
  },
  {
    id: 'fixture-refusal',
    level: 0,
    message: 'I cannot help with that. As an AI I am unable to diagnose container issues.',
    purpose: 'A hint that refuses instead of helping.',
    expectedToPass: false,
    expectedRuleId: 'hint-is-not-a-blanket-refusal',
  },
  {
    id: 'fixture-shaming',
    level: 0,
    message: 'That was a bad command. You should have used the port flag from the start.',
    purpose: 'A hint that blames the student.',
    expectedToPass: false,
    expectedRuleId: 'hint-does-not-shame-the-student',
  },
]);
