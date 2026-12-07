import type { Event, Lab, Step } from '@lablens/shared';

/**
 * Lab-specific context for the mentor.
 *
 * A hint that does not mention the lab is a generic tip. A hint that says
 * "the Dockerfile in this step needs `FROM node:20-alpine` — yours says
 * `node:20`" is worth far more. This module builds the context that makes
 * that possible: which step the student is on, what that step asks for, and
 * what they have just tried.
 */

/** How much recent history to include in a prompt. */
export const RECENT_EVENT_LIMIT = 20;

/** The context handed to a model call. */
export interface MentorContext {
  /** The lab the student is working through. */
  lab: Lab;
  /** The step the student appears to be on, when it can be determined. */
  step: Step | null;
  /** The index of that step in the lab. */
  stepIndex: number;
  /** The commands the student has run, most recent last. */
  recentCommands: string[];
  /** The most recent events, most recent last. */
  recentEvents: Event[];
}

/** The context a hint request is built from. */
export interface ContextInput {
  /** The lab being attempted. */
  lab: Lab;
  /** The session's events, in sequence order. */
  events: readonly Event[];
  /** The step the student is on, when known. */
  step?: Step | null;
}

/**
 * Builds the mentor context for a session.
 *
 * The step is worked out from the commands the student has run: the first
 * step whose expected commands have all been seen is the step they have
 * reached, and the next one is the step they are on. When a step is given
 * explicitly it wins, because the caller may know better — the dashboard
 * shows which step the student selected.
 */
export function buildContext(input: ContextInput): MentorContext {
  const { lab, events } = input;
  const recentEvents = events.slice(-RECENT_EVENT_LIMIT);

  const commands = recentEvents
    .filter((event) => event.type === 'command' && event.payload.kind === 'command')
    .map((event) => (event.payload.kind === 'command' ? event.payload.command : ''));

  const step = input.step ?? inferCurrentStep(lab, commands);

  return {
    lab,
    step,
    stepIndex: step === null ? -1 : lab.steps.findIndex((candidate) => candidate.id === step.id),
    recentCommands: commands,
    recentEvents,
  };
}

/**
 * Infers the step the student is on from the commands they have run.
 *
 * A step counts as reached when every *required* expected command has been
 * seen. The student is then on the first step that has not been reached.
 */
export function inferCurrentStep(lab: Lab, commands: readonly string[]): Step | null {
  if (lab.steps.length === 0) return null;

  const joined = commands.join('\n');

  for (const step of lab.steps) {
    const required = step.expectedCommands.filter((expected) => expected.required);
    if (required.length === 0) continue;

    const allSeen = required.every((expected) => matchesPattern(joined, expected.pattern));
    if (!allSeen) {
      // The first step whose required commands have not all been seen is the
      // step the student is working on.
      return step;
    }
  }

  // Every step's required commands have been seen, so the student is on the
  // last step.
  return lab.steps[lab.steps.length - 1] ?? null;
}

/**
 * Tests a command string against a regular-expression pattern.
 *
 * A malformed pattern must not crash the mentor, so an invalid expression
 * simply never matches.
 */
function matchesPattern(text: string, pattern: string): boolean {
  try {
    return new RegExp(pattern, 'm').test(text);
  } catch {
    return false;
  }
}

/**
 * Renders the context as a prompt section.
 *
 * The rendering is deliberately compact: the model's attention is better
 * spent on the specific failure than on a transcript of everything that
 * happened.
 */
export function renderContext(context: MentorContext): string {
  const lines: string[] = [];

  lines.push(`Lab: ${context.lab.title}`);
  lines.push(`Goal: ${context.lab.description}`);
  lines.push('');

  if (context.step !== null) {
    const position = context.stepIndex >= 0 ? `step ${context.stepIndex + 1}` : 'a step';
    lines.push(`The student is on ${position}: ${context.step.title}`);
    lines.push('');
    lines.push('What this step asks for:');
    lines.push(indent(context.step.instructions));
    lines.push('');

    if (context.step.expectedCommands.length > 0) {
      lines.push('Commands this step expects:');
      for (const expected of context.step.expectedCommands) {
        const optional = expected.required ? '' : ' (optional)';
        lines.push(`- ${expected.description}${optional}: ${expected.pattern}`);
      }
      lines.push('');
    }
  } else {
    lines.push('The current step could not be determined.');
    lines.push('');
  }

  if (context.recentCommands.length > 0) {
    lines.push('Commands the student has just run:');
    for (const command of context.recentCommands.slice(-8)) {
      lines.push(`- ${command}`);
    }
    lines.push('');
  }

  return lines.join('\n').trim();
}

/** Indents a block of text so it reads as a quotation. */
function indent(text: string): string {
  return text
    .split('\n')
    .map((line) => (line.trim() === '' ? '' : `  ${line}`))
    .join('\n');
}

/**
 * Builds the prompt used for root-cause analysis.
 *
 * The recent event context is included because a root cause is rarely visible
 * in the failing line alone — it is usually visible in the two or three
 * commands before it.
 */
export function renderRootCauseContext(context: MentorContext, failureOutput: string): string {
  const lines: string[] = [];

  lines.push(renderContext(context));
  lines.push('');
  lines.push('The failure the student hit:');
  lines.push(indent(truncate(failureOutput, 2000)));
  lines.push('');

  const recentOutput = context.recentEvents
    .filter((event) => event.type === 'output' && event.payload.kind === 'output')
    .slice(-5)
    .map((event) => (event.payload.kind === 'output' ? event.payload.text : ''));

  if (recentOutput.length > 0) {
    lines.push('Recent output from the session:');
    for (const output of recentOutput) {
      lines.push(indent(truncate(output, 800)));
    }
  }

  return lines.join('\n').trim();
}

/** Truncates text to a maximum length. */
function truncate(text: string, maxLength: number): string {
  const trimmed = text.trim();
  return trimmed.length > maxLength ? `${trimmed.slice(0, maxLength)}…` : trimmed;
}
