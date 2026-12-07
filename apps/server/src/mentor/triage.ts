import { z } from 'zod';
import type { Event } from '@lablens/shared';

/**
 * Rule-based triage.
 *
 * This is the cheap first stage of the mentor pipeline. It runs before any
 * model is consulted, because most failures are recognisable from their
 * output alone — and a rule that matches costs nothing, answers in
 * microseconds, and never hallucinates.
 *
 * A rule match is a *hypothesis*, not a verdict. The triage result says
 * "this looks like a permission problem", which the classifier then confirms
 * or rejects using the actual command and step context.
 */

/** The categories of failure triage can recognise. */
export const failureCategorySchema = z.enum([
  'permission_denied',
  'port_in_use',
  'command_not_found',
  'syntax_error',
  'wrong_directory',
  'file_not_found',
  'network',
  'unknown',
]);
export type FailureCategory = z.infer<typeof failureCategorySchema>;

/** How confident triage is in its match. */
export const triageConfidenceSchema = z.enum(['certain', 'likely', 'weak']);
export type TriageConfidence = z.infer<typeof triageConfidenceSchema>;

/** The outcome of the rule-based triage stage. */
export const triageResultSchema = z.object({
  /** Whether the event looks like a failure at all. */
  isFailure: z.boolean(),
  /** The recognised category, or `unknown`. */
  category: failureCategorySchema,
  /** How confident the rule match is. */
  confidence: triageConfidenceSchema,
  /** The rule that matched, for traceability. */
  ruleId: z.string().nullable(),
  /** A short, factual description of what was detected. */
  summary: z.string(),
  /** The output text the rules were matched against. */
  evidence: z.string(),
});
export type TriageResult = z.infer<typeof triageResultSchema>;

/** A single recognition rule. */
interface TriageRule {
  /** Stable identifier, used in logs and tests. */
  id: string;
  /** The category the rule detects. */
  category: FailureCategory;
  /** How confident a match is. */
  confidence: TriageConfidence;
  /** The pattern that must appear in the output. */
  pattern: RegExp;
  /** A short description of what the rule detects. */
  description: string;
}

/**
 * The recognition rules, in priority order.
 *
 * The order matters: `permission_denied` is checked before `command_not_found`
 * because a message like "permission denied, try 'sudo apt install'" contains
 * both a denial and the name of a missing command, and the denial is the
 * actual cause.
 */
export const TRIAGE_RULES: readonly TriageRule[] = [
  {
    id: 'permission-denied',
    category: 'permission_denied',
    confidence: 'certain',
    pattern:
      /\b(permission denied|operation not permitted|access is denied|operation not allowed|not permitted|EACCES)\b/i,
    description: 'The command was refused for lack of permissions',
  },
  {
    id: 'port-in-use',
    category: 'port_in_use',
    confidence: 'certain',
    pattern:
      /\b(address already in use|bind: address already in use|port is already in use|EADDRINUSE|already listening on|only one usage of each socket address)\b/i,
    description: 'The port the command tried to bind is already taken',
  },
  {
    id: 'command-not-found',
    category: 'command_not_found',
    confidence: 'certain',
    pattern:
      /\b(command not found|is not recognized as an internal or external command|executable file not found|not found: .*[/\\]bin[/\\]|ENOENT[^:]*not found)\b/i,
    description: 'The command itself does not exist',
  },
  {
    id: 'wrong-directory',
    category: 'wrong_directory',
    confidence: 'likely',
    pattern:
      /\b(no such file or directory|cannot find the (file|path) specified|does not exist|not a directory)\b/i,
    description: 'The command ran in the wrong directory, or the target is missing',
  },
  {
    id: 'syntax-error',
    category: 'syntax_error',
    confidence: 'certain',
    pattern:
      /\b(syntax error|parse error|parsing error|unexpected end of (stream|input)|invalid (yaml|json|character)|could not find expected|bad indentation|mapping values are not allowed|trailing comma|unexpected token)\b/i,
    description: 'A configuration file could not be parsed',
  },
  {
    id: 'file-not-found',
    category: 'file_not_found',
    confidence: 'likely',
    pattern: /\b(no such file or directory|file not found|does not exist)\b/i,
    description: 'A required file is missing',
  },
  {
    id: 'network',
    category: 'network',
    confidence: 'likely',
    pattern:
      /\b(connection refused|connection timed out|network is unreachable|could not resolve host|temporary failure in name resolution|dial tcp .*connect: connection refused)\b/i,
    description: 'The command could not reach a remote host',
  },
];

/**
 * Runs the rule-based triage stage.
 *
 * The event must be a failure for triage to report one: a non-zero exit
 * code, or error output that names a recognised pattern.
 *
 * @param event The event to triage.
 * @returns What triage could determine from rules alone.
 */
export function triage(event: Event): TriageResult {
  const output = collectOutput(event);

  // A command event is the student typing something. It says nothing about
  // whether the command worked, so it is never a failure on its own — the
  // exit event that follows it carries that information.
  if (event.type === 'command' || event.type === 'fileChange' || event.type === 'note') {
    return noFailure('The event is not a command result', output);
  }

  // A clean exit is never a failure, whatever the output happened to contain.
  if (event.type === 'exit' && event.payload.kind === 'exit' && event.payload.exitCode === 0) {
    return noFailure('The command exited successfully', output);
  }

  // Output on standard output is the command working. It only becomes a
  // failure if one of the rules recognises a known error in it — plenty of
  // commands print "error" or "not found" as part of ordinary progress
  // output. Output on standard error is a tool saying something went wrong,
  // which is a failure even when no rule recognises the cause.
  const isStandardOutput =
    event.type === 'output' && event.payload.kind === 'output' && event.payload.stream === 'stdout';

  const exitCode =
    event.type === 'exit' && event.payload.kind === 'exit' ? event.payload.exitCode : null;

  for (const rule of TRIAGE_RULES) {
    if (!rule.pattern.test(output)) continue;

    return {
      isFailure: true,
      category: rule.category,
      confidence: rule.confidence,
      ruleId: rule.id,
      summary: rule.description,
      evidence: excerpt(output, rule.pattern),
    };
  }

  // A non-zero exit with no recognised pattern is still a failure; it just
  // has no known cause, which is what sends it to the classifier.
  if (exitCode !== null && exitCode !== 0) {
    return {
      isFailure: true,
      category: 'unknown',
      confidence: 'weak',
      ruleId: null,
      summary: `The command exited with code ${exitCode}`,
      evidence: excerpt(output, null),
    };
  }

  // Standard output with no recognised error pattern is the command working.
  if (isStandardOutput) {
    return noFailure('The command produced no error', output);
  }

  return {
    isFailure: true,
    category: 'unknown',
    confidence: 'weak',
    ruleId: null,
    summary: 'The command reported an error',
    evidence: excerpt(output, null),
  };
}

/**
 * Collects the text triage matches against.
 *
 * The output event is the useful one; a command or exit event carries the
 * context but not the error text.
 */
function collectOutput(event: Event): string {
  if (event.type === 'output' && event.payload.kind === 'output') {
    return event.payload.text;
  }
  if (event.type === 'exit' && event.payload.kind === 'exit') {
    return `exit code ${event.payload.exitCode}`;
  }
  return '';
}

/**
 * Builds a result describing the absence of a failure.
 */
function noFailure(summary: string, evidence: string): TriageResult {
  return {
    isFailure: false,
    category: 'unknown',
    confidence: 'certain',
    ruleId: null,
    summary,
    evidence: excerpt(evidence, null),
  };
}

/**
 * Extracts a short excerpt around the match.
 *
 * The excerpt is what gets shown to the model and logged, so it is bounded:
 * a megabyte of build output is not useful context and would swamp the
 * prompt.
 */
function excerpt(text: string, pattern: RegExp | null): string {
  const trimmed = text.trim();
  if (trimmed === '') return '';

  const match = pattern === null ? null : pattern.exec(trimmed);
  if (match === null) {
    return trimmed.length > 500 ? `${trimmed.slice(0, 500)}…` : trimmed;
  }

  const start = Math.max(0, match.index - 200);
  const end = Math.min(trimmed.length, match.index + match[0].length + 200);
  const excerptText = trimmed.slice(start, end);

  return start > 0 ? `…${excerptText}` : excerptText;
}

/**
 * Whether a category is one the rules recognise with confidence.
 *
 * `unknown` means the rules found no explanation, which is the signal to
 * escalate to the expensive model.
 */
export function isUnclassified(category: FailureCategory): boolean {
  return category === 'unknown';
}
