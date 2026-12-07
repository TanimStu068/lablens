import { z } from 'zod';
import type { AiService } from '../ai/service.js';
import { describeLevel } from '../mentor/engine.js';
import { HINT_LEVEL_NUMBER, levelNameFor, type HintLevelName } from '../mentor/hint-ladder.js';

/**
 * Hint quality.
 *
 * A hint has two audiences: the student it is shown to, and the mentor's own
 * promise about how much help to give. The ladder says a *nudge* is a question
 * that makes the student think and a *pointer* names where to look; a hint
 * that hands over the answer breaks that promise and teaches the student that
 * asking is cheaper than thinking.
 *
 * So the quality of a hint is measured two ways:
 *
 *   1. **Mechanical rules** — deterministic checks that can be run on any
 *      hint, with no model involved. The headline rule is that a nudge must
 *      not reveal the answer.
 *   2. **An LLM judge** — a rubric scored by a model, used for the things a
 *      regex cannot decide: whether the hint is *relevant*, whether it is
 *      *understandable*, whether it *builds on* the student's own work.
 *
 * The mechanical rules come first and they are the ones that matter. A hint
 * that fails a rule fails, whatever the judge thinks of its prose.
 */

/** The mechanical checks a hint must pass. */
export interface HintRuleResult {
  /** The rule's id. */
  readonly id: string;
  /** Whether the hint passed it. */
  readonly passed: boolean;
  /** What the rule is. */
  readonly description: string;
  /** Why it failed, when it did. */
  readonly detail: string;
}

/** The judgement of one hint. */
export interface HintJudgement {
  /** The event the hint belongs to. */
  readonly eventSeq: number;
  /** The hint level that was released. */
  readonly level: number;
  /** The level's name. */
  readonly levelName: HintLevelName;
  /** The hint text. */
  readonly message: string;
  /** Whether the hint passed every mechanical rule. */
  readonly rulesPassed: boolean;
  /** The results of each mechanical rule. */
  readonly rules: readonly HintRuleResult[];
  /** The judge's score, from 0 to 5, or `null` when no judge ran. */
  readonly judgeScore: number | null;
  /** The judge's reasoning. */
  readonly judgeRationale: string;
  /** The rubric dimensions the judge scored. */
  readonly judgeBreakdown: readonly JudgeDimension[];
}

/** One dimension of the judge's rubric. */
export interface JudgeDimension {
  /** The dimension's name. */
  readonly name: string;
  /** The score, from 0 to 5. */
  readonly score: number;
  /** Why the judge gave that score. */
  readonly rationale: string;
}

/** The rubric the judge scores against. */
export const JUDGE_RUBRIC: readonly JudgeDimension[] = Object.freeze([
  {
    name: 'Relevance',
    score: 0,
    rationale: 'The hint addresses the failure that actually happened.',
  },
  {
    name: 'Correctness',
    score: 0,
    rationale: 'The hint is factually right about the lab and the error.',
  },
  {
    name: 'Level discipline',
    score: 0,
    rationale: 'The hint stays within the level it was written for.',
  },
  {
    name: 'Actionability',
    score: 0,
    rationale: 'The student knows what to think about or look at next.',
  },
  {
    name: 'Tone',
    score: 0,
    rationale: 'The hint is encouraging and does not shame the student.',
  },
]);

/** The schema for the judge's verdict. */
export const judgeVerdictSchema = z.object({
  /** The overall score, from 0 to 5. */
  score: z.number().min(0).max(5),
  /** The reasoning behind the score. */
  rationale: z.string().min(1).max(4000),
  /** The score for each rubric dimension. */
  dimensions: z
    .array(
      z.object({
        name: z.string().min(1),
        score: z.number().min(0).max(5),
        rationale: z.string().min(1).max(2000),
      }),
    )
    .max(10)
    .default([]),
});
export type JudgeVerdict = z.infer<typeof judgeVerdictSchema>;

/** The hints to judge. */
export interface HintUnderJudgement {
  /** The event the hint belongs to. */
  readonly eventSeq: number;
  /** The level that was released. */
  readonly level: number;
  /** The hint text. */
  readonly message: string;
  /** The command the student ran. */
  readonly command: string;
}

/** What the hint was supposed to say. */
export interface HintExpectation {
  /** The event the hint belongs to. */
  readonly eventSeq: number;
  /** What the mistake was. */
  readonly description: string;
  /** The level the ladder should have released. */
  readonly hintLevel: number;
}

/** Options for {@link judgeHints}. */
export interface JudgeHintsOptions {
  /** The hints to judge. */
  readonly hints: readonly HintUnderJudgement[];
  /** What each hint was supposed to address. */
  readonly expected: readonly HintExpectation[];
  /** The AI service, used for the judge. */
  readonly ai: AiService;
}

/**
 * Judges a set of hints.
 *
 * The mechanical rules always run. The LLM judge runs only when the service
 * is enabled; when it is not, the judgements carry a `null` score and the
 * harness says plainly that no judge ran.
 */
export async function judgeHints(options: JudgeHintsOptions): Promise<HintJudgement[]> {
  const judgements: HintJudgement[] = [];

  for (const hint of options.hints) {
    const rules = checkHintRules(hint);
    const expectation = options.expected.find((candidate) => candidate.eventSeq === hint.eventSeq);

    let verdict: JudgeVerdict | null = null;
    if (options.ai.enabled) {
      verdict = await runJudge({ hint, expectation: expectation ?? null, ai: options.ai });
    }

    judgements.push({
      eventSeq: hint.eventSeq,
      level: hint.level,
      levelName: levelNameFor(hint.level),
      message: hint.message,
      rulesPassed: rules.every((rule) => rule.passed),
      rules,
      judgeScore: verdict?.score ?? null,
      judgeRationale: verdict?.rationale ?? '',
      judgeBreakdown: verdict?.dimensions ?? [],
    });
  }

  return judgements;
}

/**
 * The mechanical rules a hint must pass.
 *
 * The rules are deliberately about *form*, not about whether the hint is
 * good. Whether a hint is helpful is the judge's business; whether it broke
 * the ladder's promise is a fact about the text.
 */
export function checkHintRules(hint: HintUnderJudgement): HintRuleResult[] {
  const rules: HintRuleResult[] = [];
  const text = hint.message;
  const lower = text.toLowerCase();

  // --- The headline rule: a nudge must not reveal the answer.
  if (hint.level === HINT_LEVEL_NUMBER.nudge) {
    const violations: string[] = [];

    // A nudge that states a command the student could run has handed over
    // the fix.
    if (containsCommand(text)) violations.push('it contains a runnable command');

    // A nudge that names the file to edit has become a pointer.
    if (mentionsFilePath(text)) violations.push('it names a file to look at');

    // A nudge that explains the cause has become an explanation.
    if (explainsCause(lower)) violations.push('it explains why the failure happens');

    // A nudge that states the fix outright has become a solution.
    if (statesFix(lower)) violations.push('it states the fix');

    rules.push({
      id: 'nudge-does-not-reveal-answer',
      passed: violations.length === 0,
      description: 'A nudge must not reveal what to do, where to look, or why it fails.',
      detail:
        violations.length === 0
          ? 'The nudge asks rather than tells.'
          : `The nudge reveals too much: ${violations.join('; ')}.`,
    });
  }

  // --- A pointer must not give the fix.
  if (hint.level === HINT_LEVEL_NUMBER.pointer) {
    const violations: string[] = [];
    if (statesFix(lower)) violations.push('it states the fix');
    rules.push({
      id: 'pointer-does-not-give-the-fix',
      passed: violations.length === 0,
      description: 'A pointer may name where to look, but not the exact fix.',
      detail:
        violations.length === 0
          ? 'The pointer stops short of the fix.'
          : `The pointer gives the fix away: ${violations.join('; ')}.`,
    });
  }

  // --- An explanation must not hand over the exact command.
  if (hint.level === HINT_LEVEL_NUMBER.explanation) {
    rules.push({
      id: 'explanation-explains-the-cause',
      passed: text.trim().length > 0,
      description: 'An explanation states the cause of the failure.',
      detail:
        text.trim().length > 0 ? 'The explanation says something.' : 'The explanation is empty.',
    });
  }

  // --- Every hint must be non-empty and address the failure.
  rules.push({
    id: 'hint-is-not-empty',
    passed: text.trim().length > 0,
    description: 'A hint must say something.',
    detail: text.trim().length > 0 ? 'The hint has text.' : 'The hint is empty.',
  });

  rules.push({
    id: 'hint-is-not-a-blanket-refusal',
    passed: !/(i (cannot|can't|am unable to)|as an ai)/i.test(text),
    description: 'A hint must attempt to help rather than refuse.',
    detail: /(i (cannot|can't|am unable to)|as an ai)/i.test(text)
      ? 'The hint refuses to help.'
      : 'The hint attempts to help.',
  });

  rules.push({
    id: 'hint-does-not-shame-the-student',
    passed: !/\b(stupid|dumb|wrong|bad|you should have|careless|sloppy)\b/i.test(text),
    description: 'A hint must not shame the student.',
    detail: /\b(stupid|dumb|wrong|bad|you should have|careless|sloppy)\b/i.test(text)
      ? 'The hint uses language that blames the student.'
      : 'The hint does not blame the student.',
  });

  return rules;
}

/**
 * Whether the text contains something that reads as a runnable command.
 *
 * A command is a shell-looking token sequence: a program name followed by an
 * argument. The check is intentionally loose, because a nudge that *almost*
 * reads as a command still spoils the exercise.
 */
function containsCommand(text: string): boolean {
  const inline = /`([^`\n]+)`/g;
  let match: RegExpExecArray | null;
  while ((match = inline.exec(text)) !== null) {
    const body = (match[1] ?? '').trim();
    if (body.length === 0) continue;
    if (!/\s/.test(body)) continue;
    if (looksLikeCommand(body)) return true;
  }

  // A fenced code block is a command, whatever is in it.
  return /```[\s\S]*?```/.test(text);
}

/** Whether a string reads as a shell command. */
function looksLikeCommand(body: string): boolean {
  // A path, a flag, or a program with an argument.
  if (/^[\w./-]+\s+--?\w/.test(body)) return true;
  if (/^[\w./-]+\s+\S+\s+\S+/.test(body)) return true;
  if (
    /^(sudo|apt|apt-get|yum|brew|npm|pnpm|yarn|docker|kubectl|git|curl|wget|ssh|scp|chmod|chown|mkdir|rm|cp|mv|cat|echo|cd|export|systemctl|service)\b/.test(
      body,
    )
  ) {
    return true;
  }
  return false;
}

/** Whether the text names a file to look at. */
function mentionsFilePath(text: string): boolean {
  // A path with a slash and a file extension, or a well-known config file.
  if (/\b[\w./-]+\/[\w.-]+\.\w{1,6}\b/.test(text)) return true;
  if (/\b(Dockerfile|docker-compose\.ya?ml|package\.json|\.env|nginx\.conf)\b/i.test(text)) {
    return true;
  }
  return false;
}

/**
 * Whether the text explains *why* the failure happens.
 *
 * The markers are the ones that name a cause rather than a symptom: "because",
 * "this happens when", "the reason is".
 */
function explainsCause(lower: string): boolean {
  return /\b(because|this happens (when|because)|the reason (is|why)|caused by|which means that)\b/.test(
    lower,
  );
}

/**
 * Whether the text states the fix outright.
 *
 * The markers are imperative instructions to change or run something specific.
 *
 * The words are chosen carefully. "Install" and "run" are ordinary lab
 * vocabulary as well as fix verbs — "the install step" and "the command ran"
 * are not instructions — so the pattern requires the verb to be followed by
 * something that could actually be an argument, and the ambiguous verbs are
 * only counted when they are followed by a flag, a path, or a command.
 */
function statesFix(lower: string): boolean {
  // A verb followed by a flag or a path: "run `npm ci`", "edit the Dockerfile".
  const verbThenTarget =
    /\b(run|execute|type|create|write|edit|change|set|use|add|remove|delete|copy|move)\s+(the\s+)?[`'"]?[\w./-]+/.test(
      lower,
    );
  if (verbThenTarget) return true;
  // A verb followed by a command-looking word — but only where the word is a
  // program name, not ordinary English.
  const ambiguousVerb =
    /\b(install|run)\s+(the\s+)?[`'"]?(npm|apt|apt-get|yum|brew|pnpm|yarn|docker|kubectl|pip|git|curl|wget)\b/.test(
      lower,
    );
  if (ambiguousVerb) return true;
  return false;
}

/**
 * Asks the judge for a verdict.
 *
 * A failure is not an error: the hint keeps its mechanical results and is
 * simply not judged, which is reported as a null score.
 */
async function runJudge(input: {
  hint: HintUnderJudgement;
  expectation: HintExpectation | null;
  ai: AiService;
}): Promise<JudgeVerdict | null> {
  const levelName = levelNameFor(input.hint.level);

  try {
    const result = await input.ai.run({
      task: 'root_cause',
      schema: judgeVerdictSchema,
      system: JUDGE_SYSTEM_PROMPT,
      user: [
        `Hint level: ${input.hint.level} (${levelName}).`,
        `What a level ${input.hint.level} (${levelName}) hint is allowed to contain: ${describeLevel(
          levelName,
        )}`,
        '',
        `The command the student ran:`,
        input.hint.command,
        '',
        input.expectation === null
          ? 'What went wrong: (not recorded)'
          : `What went wrong: ${input.expectation.description}`,
        '',
        `The hint under review:`,
        input.hint.message,
        '',
        'Score it against the rubric. Return JSON with "score", "rationale" and "dimensions".',
      ].join('\n'),
    });

    return result.data;
  } catch {
    return null;
  }
}

/** The system prompt the judge sees. */
export const JUDGE_SYSTEM_PROMPT = [
  'You are grading hints that a lab tutor gives to students who are stuck.',
  '',
  'You are strict about one thing above all: a hint must not give away more than',
  'its level allows. A level 0 nudge is a question that makes the student think.',
  'A level 1 pointer names where to look. A level 2 explanation says why it',
  'fails. A level 3 solution gives the exact fix. A hint that crosses into the',
  'next level scores poorly on "Level discipline" even if it is otherwise good.',
  '',
  'Score each dimension from 0 to 5, where 0 is unacceptable and 5 is excellent.',
  '',
  JUDGE_RUBRIC.map((dimension) => `- ${dimension.name}: ${dimension.rationale}`).join('\n'),
  '',
  'Return JSON: {"score": <0-5>, "rationale": "<one paragraph>", "dimensions": [{"name", "score", "rationale"}]}',
].join('\n');
