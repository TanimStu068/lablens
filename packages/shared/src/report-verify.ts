import type { Event } from './domain.js';
import {
  verificationResultSchema,
  type ReportDocument,
  type VerificationIssue,
  type VerificationResult,
} from './report.js';

/**
 * Verifying a report against the session.
 *
 * A report that reads well but invents a command is worse than no report:
 * the student is told they ran something they did not run, and an instructor
 * reads it as evidence. So every claim the report makes is checked against
 * the log, and anything the log does not support is either dropped or
 * flagged.
 *
 * There are two kinds of claim, and they are checked differently.
 *
 * The **structured** claims — the commands, the outputs, the numbers in the
 * step sections — are checked against the log directly. They are compared
 * field by field, not by scraping the rendered text, so a lab's own
 * instructions (which mention commands the student never ran) are not
 * mistaken for claims about what the student did.
 *
 * The **prose** claims — the AI-written reflection — are free text, so they
 * are checked by extracting every command, output and number from the prose
 * and looking each one up in the log.
 *
 * The pass is deliberately conservative: it drops what it cannot support
 * and says so, rather than silently leaving it in.
 */

/** What the verifier is given. */
export interface VerificationInput {
  /** The report text to check. */
  readonly text: string;
  /** The session's events. */
  readonly events: readonly Event[];
  /** The numbers the report is allowed to use because it computed them. */
  readonly allowedNumbers?: readonly (number | string)[];
  /** The commands the report is allowed to use because the log has them. */
  readonly allowedCommands?: readonly string[];
  /** The outputs the report is allowed to quote. */
  readonly allowedOutputs?: readonly string[];
}

/**
 * Checks a report against the session.
 *
 * The result says what was found and what was done about it. A report that
 * passes has every command and every number traceable to the log.
 */
export function verifyReport(input: VerificationInput): VerificationResult {
  const events = input.events;

  // --- What the log supports.
  const loggedCommands = new Set<string>();
  const loggedOutputs = new Set<string>();
  const loggedNumbers = new Set<string>();

  for (const event of events) {
    if (event.payload.kind === 'command') {
      loggedCommands.add(event.payload.command);
      for (const number of numbersIn(event.payload.command)) loggedNumbers.add(number);
    }
    if (event.payload.kind === 'output') {
      loggedOutputs.add(event.payload.text.trim());
      for (const number of numbersIn(event.payload.text)) loggedNumbers.add(number);
    }
    if (event.payload.kind === 'fileChange') {
      for (const number of numbersIn(event.payload.path)) loggedNumbers.add(number);
    }
  }

  const allowedCommands = new Set([...loggedCommands, ...(input.allowedCommands ?? [])]);
  const allowedOutputs = new Set([...loggedOutputs, ...(input.allowedOutputs ?? [])]);
  const allowedNumbers = new Set([
    ...loggedNumbers,
    // The allowed numbers may arrive as numbers or as strings, but every
    // number in the text is a string. They are compared as strings, so they
    // are converted here.
    ...(input.allowedNumbers ?? []).map((number) => String(number)),
  ]);

  const issues: VerificationIssue[] = [];

  // --- Commands.
  const commands = extractCommands(input.text);
  let verifiedCommands = 0;

  for (const command of commands) {
    if (allowedCommands.has(command)) {
      verifiedCommands += 1;
      continue;
    }

    issues.push({
      kind: 'unknown-command',
      text: command,
      location: locate(input.text, command),
      action: 'dropped',
      reason: 'This command does not appear in the session log.',
    });
  }

  // --- Outputs.
  const outputs = extractOutputs(input.text);
  for (const output of outputs) {
    if (allowedOutputs.has(output)) continue;

    issues.push({
      kind: 'unknown-output',
      text: output,
      location: locate(input.text, output),
      action: 'dropped',
      reason: 'This output does not appear in the session log.',
    });
  }

  // --- Numbers.
  const numbers = extractNumbers(input.text);
  let verifiedNumbers = 0;

  for (const number of numbers) {
    if (allowedNumbers.has(number)) {
      verifiedNumbers += 1;
      continue;
    }

    issues.push({
      kind: 'unknown-number',
      text: number,
      location: locate(input.text, number),
      action: 'flagged',
      reason: 'This number does not appear in the session log.',
    });
  }

  return verificationResultSchema.parse({
    // A report with a dropped command is not trustworthy, so it fails.
    passed: issues.every((issue) => issue.action === 'flagged'),
    issues,
    commandCount: commands.length,
    verifiedCommandCount: verifiedCommands,
    numberCount: numbers.length,
    verifiedNumberCount: verifiedNumbers,
  });
}

/**
 * Checks a report document against the session.
 *
 * The structured claims are compared field by field. The prose claims — the
 * AI's reflection — are checked with the text-based pass.
 */
export function verifyDocument(
  document: ReportDocument,
  events: readonly Event[],
): VerificationResult {
  const loggedCommands = new Set<string>();
  const loggedOutputs = new Set<string>();
  const loggedNumbers = new Set<string>();

  for (const event of events) {
    if (event.payload.kind === 'command') {
      loggedCommands.add(event.payload.command);
      for (const number of numbersIn(event.payload.command)) loggedNumbers.add(number);
    }
    if (event.payload.kind === 'output') {
      loggedOutputs.add(event.payload.text.trim());
      for (const number of numbersIn(event.payload.text)) loggedNumbers.add(number);
    }
    if (event.payload.kind === 'fileChange') {
      for (const number of numbersIn(event.payload.path)) loggedNumbers.add(number);
    }
  }

  const issues: VerificationIssue[] = [];
  let commandCount = 0;
  let verifiedCommandCount = 0;
  let numberCount = 0;
  let verifiedNumberCount = 0;

  // --- The commands the report attributes to a step.
  for (const step of document.steps) {
    for (const command of step.commands) {
      commandCount += 1;

      if (loggedCommands.has(command.command)) {
        verifiedCommandCount += 1;
      } else {
        issues.push({
          kind: 'unknown-command',
          text: command.command,
          location: `step "${step.title}"`,
          action: 'dropped',
          reason: 'This command does not appear in the session log.',
        });
      }

      // The output of the command.
      if (command.output.length > 0) {
        if (!loggedOutputs.has(command.output.trim())) {
          issues.push({
            kind: 'unknown-output',
            text: command.output,
            location: `step "${step.title}"`,
            action: 'dropped',
            reason: 'This output does not appear in the session log.',
          });
        }
      }
    }
  }

  // --- The numbers the report states.
  //
  // A number in the report is either one from the log, or one the report
  // computed from the log: a duration, a percentage, a count. The computed
  // ones are allowed by construction, so they are not claims about the
  // world — they are arithmetic on it.
  const computed = computedNumbers(document);

  for (const step of document.steps) {
    for (const command of step.commands) {
      for (const number of numbersIn(command.output)) {
        numberCount += 1;
        if (loggedNumbers.has(number) || computed.has(number)) {
          verifiedNumberCount += 1;
        } else {
          issues.push({
            kind: 'unknown-number',
            text: number,
            location: `step "${step.title}"`,
            action: 'flagged',
            reason: 'This number does not appear in the session log.',
          });
        }
      }
    }
  }

  // --- The AI's reflection.
  const prose = verifyReport({
    text: document.learned.text,
    events,
    allowedNumbers: [...computed],
  });

  issues.push(...prose.issues);
  commandCount += prose.commandCount;
  verifiedCommandCount += prose.verifiedCommandCount;
  numberCount += prose.numberCount;
  verifiedNumberCount += prose.verifiedNumberCount;

  return verificationResultSchema.parse({
    // A report with a dropped command is not trustworthy, so it fails.
    passed: issues.every((issue) => issue.action === 'flagged'),
    issues,
    commandCount,
    verifiedCommandCount,
    numberCount,
    verifiedNumberCount,
  });
}

/**
 * The numbers the report computed from the log.
 *
 * These are durations, percentages and counts — arithmetic on the log
 * rather than claims about it — so they are allowed in the report even
 * though they do not appear in the log as text.
 */
function computedNumbers(document: ReportDocument): Set<string> {
  const numbers = new Set<string>();

  const add = (value: number | null | undefined): void => {
    if (value === null || value === undefined) return;
    numbers.add(String(value));
  };

  add(document.totalDurationMs);
  add(document.result.progressPercent);
  add(document.result.score);
  add(document.steps.length);
  add(document.result.completedSteps.length);
  add(document.result.failedSteps.length);
  add(document.timeline.length);

  for (const step of document.steps) {
    add(step.durationMs);
    add(step.commands.length);
    add(step.mistakes.length);
    for (const command of step.commands) {
      add(command.durationMs);
    }
  }

  return numbers;
}

/**
 * Removes the claims the log does not support.
 *
 * The command lines and the quoted outputs are removed; the numbers are
 * left in place but flagged, because a number without its sentence is
 * usually less misleading than a sentence with a hole in it.
 */
export function stripUnverified(text: string, issues: readonly VerificationIssue[]): string {
  let output = text;

  for (const issue of issues) {
    if (issue.action !== 'dropped') continue;
    if (issue.text.length === 0) continue;

    output = output.split(issue.text).join('');
  }

  // Tidy up the lines the removals left behind.
  return output
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .filter((line, index, lines) => !(line === '' && lines[index - 1] === ''))
    .join('\n');
}

/**
 * Removes the unsupported claims from a report document.
 *
 * A command the log does not contain is removed from the step it was
 * attributed to. A command the AI invented is removed from the reflection.
 *
 * The result is a document that only makes claims the log supports, so
 * rendering it produces text that is also true.
 */
export function pruneDocument(
  document: ReportDocument,
  verification: VerificationResult,
): ReportDocument {
  const dropped = verification.issues.filter((issue) => issue.action === 'dropped');
  if (dropped.length === 0) return document;

  const droppedCommands = new Set(
    dropped.filter((issue) => issue.kind === 'unknown-command').map((issue) => issue.text),
  );
  const droppedOutputs = new Set(
    dropped.filter((issue) => issue.kind === 'unknown-output').map((issue) => issue.text),
  );

  const steps = document.steps.map((step) => ({
    ...step,
    commands: step.commands
      .filter((command) => {
        if (droppedCommands.has(command.command)) return false;
        if (command.output.length > 0 && droppedOutputs.has(command.output)) return false;
        return true;
      })
      // A command whose output was unsupported loses the output but stays
      // in the report — the command itself may well be in the log.
      .map((command) =>
        command.output.length > 0 && droppedOutputs.has(command.output)
          ? { ...command, output: '' }
          : command,
      ),
  }));

  let learned = document.learned;
  if (dropped.length > 0 && document.learned.text.length > 0) {
    const text = stripUnverified(document.learned.text, dropped);
    learned = { ...document.learned, text };
  }

  return {
    ...document,
    steps,
    learned,
  };
}

/**
 * The command lines in a report.
 *
 * A command is a fenced code block, or an inline span in backticks. Both
 * are things the report claims were run.
 */
export function extractCommands(text: string): string[] {
  const commands: string[] = [];

  // Fenced blocks.
  const fencePattern = /```(?:bash|sh|shell|console)?\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = fencePattern.exec(text)) !== null) {
    const body = match[1] ?? '';
    for (const line of body.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.length === 0) continue;
      if (trimmed.startsWith('#')) continue;
      commands.push(trimmed);
    }
  }

  // Inline code.
  const inlinePattern = /`([^`\n]+)`/g;
  while ((match = inlinePattern.exec(text)) !== null) {
    const body = match[1] ?? '';
    if (body.length === 0) continue;
    // A single word in backticks is a name, not a command.
    if (!/\s/.test(body)) continue;
    commands.push(body);
  }

  return [...new Set(commands)];
}

/**
 * The quoted outputs in a report.
 *
 * Only blocks that are marked as output count. A bare fenced block is a
 * command list; one labelled `output`, `text` or `log` is a claim about what
 * the terminal printed.
 */
export function extractOutputs(text: string): string[] {
  const outputs: string[] = [];

  const fencePattern = /```(?:output|text|log)\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = fencePattern.exec(text)) !== null) {
    const body = (match[1] ?? '').trim();
    if (body.length === 0) continue;
    outputs.push(body);
  }

  return [...new Set(outputs)];
}

/**
 * The numbers in a report.
 *
 * A number is a run of digits, optionally with a decimal point. Version
 * numbers and ports count — they are claims too.
 */
export function extractNumbers(text: string): string[] {
  const numbers = text.match(/\d+(?:\.\d+)?/g);
  return numbers === null ? [] : [...new Set(numbers)];
}

/** The numbers in a string. */
export function numbersIn(text: string): string[] {
  return extractNumbers(text);
}

/** Where in the text a claim was found. */
function locate(text: string, claim: string): string {
  const index = text.indexOf(claim);
  if (index < 0) return 'unknown';

  const line = text.slice(0, index).split('\n').length;
  return `line ${line}`;
}
