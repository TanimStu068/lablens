import { describe, expect, it } from 'vitest';
import {
  extractCommands,
  extractNumbers,
  extractOutputs,
  stripUnverified,
  verifyReport,
  type VerificationInput,
} from './report-verify.js';
import type { Event } from './domain.js';

/**
 * The verification pass.
 *
 * These tests are the guarantee that a report cannot claim something the
 * session did not contain. They are written around the thing that matters:
 * a report that invents a command, and a report that invents a number.
 */

/** An event, for building a log. */
function event(
  seq: number,
  payload: Event['payload'],
  timestamp = `2024-01-01T00:00:${String(seq).padStart(2, '0')}.000Z`,
): Event {
  return {
    id: `event-${seq}`,
    sessionId: 'session-1',
    seq,
    type: payload.kind,
    timestamp,
    payload,
  };
}

/** A log with one command and its output. */
function simpleLog(): Event[] {
  return [
    event(1, { kind: 'command', command: 'ls -la' }),
    event(2, {
      kind: 'output',
      text: 'total 12\ndrwxr-xr-x  3 root root 4096 .',
      stream: 'stdout',
    }),
    event(3, { kind: 'exit', exitCode: 0, signal: null }),
  ];
}

describe('verifyReport — a report that only says what happened', () => {
  it('passes when every command and number is in the log', () => {
    const input: VerificationInput = {
      text: 'I ran `ls -la` and saw 4096 bytes.',
      events: simpleLog(),
    };

    const result = verifyReport(input);

    expect(result.passed).toBe(true);
    expect(result.issues).toHaveLength(0);
    expect(result.commandCount).toBeGreaterThan(0);
  });

  it('counts the commands and numbers it checked', () => {
    const result = verifyReport({
      text: 'I ran `ls -la` and saw 4096 bytes.',
      events: simpleLog(),
    });

    expect(result.commandCount).toBe(1);
    expect(result.verifiedCommandCount).toBe(1);
    expect(result.numberCount).toBe(1);
    expect(result.verifiedNumberCount).toBe(1);
  });
});

describe('verifyReport — a report that invents a command', () => {
  it('reports the command as an unknown command', () => {
    const result = verifyReport({
      text: 'I ran `rm -rf /` and then `ls -la`.',
      events: simpleLog(),
    });

    const issue = result.issues.find((candidate) => candidate.text === 'rm -rf /');
    expect(issue).toBeDefined();
    expect(issue?.kind).toBe('unknown-command');
    expect(issue?.action).toBe('dropped');
  });

  it('does not pass when a command was invented', () => {
    const result = verifyReport({
      text: 'I ran `rm -rf /`.',
      events: simpleLog(),
    });

    expect(result.passed).toBe(false);
  });

  it('points at the line the claim was on', () => {
    const result = verifyReport({
      text: 'Some text.\n\nI ran `rm -rf /`.',
      events: simpleLog(),
    });

    const issue = result.issues.find((candidate) => candidate.text === 'rm -rf /');
    expect(issue?.location).toBe('line 3');
  });
});

describe('verifyReport — a report that invents a number', () => {
  it('flags the number rather than dropping it', () => {
    const result = verifyReport({
      text: 'The directory had 999999 bytes.',
      events: simpleLog(),
    });

    const issue = result.issues.find((candidate) => candidate.text === '999999');
    expect(issue).toBeDefined();
    expect(issue?.kind).toBe('unknown-number');
    expect(issue?.action).toBe('flagged');
  });

  it('accepts a number the report computed itself', () => {
    const result = verifyReport({
      text: 'The report has 2 steps.',
      events: simpleLog(),
      allowedNumbers: [2],
    });

    expect(result.issues).toHaveLength(0);
    expect(result.passed).toBe(true);
  });
});

describe('verifyReport — a report that quotes output that was never produced', () => {
  it('reports the output as unknown', () => {
    const result = verifyReport({
      text: '```output\nPermission denied\n```',
      events: simpleLog(),
    });

    const issue = result.issues.find((candidate) => candidate.kind === 'unknown-output');
    expect(issue).toBeDefined();
    expect(issue?.action).toBe('dropped');
  });

  it('accepts output that is in the log', () => {
    const result = verifyReport({
      text: '```output\ntotal 12\ndrwxr-xr-x  3 root root 4096 .\n```',
      events: simpleLog(),
    });

    expect(result.issues.filter((issue) => issue.kind === 'unknown-output')).toHaveLength(0);
  });
});

describe('stripUnverified — removing what the log does not support', () => {
  it('removes a dropped command', () => {
    const verification = verifyReport({
      text: 'I ran `rm -rf /` and then `ls -la`.',
      events: simpleLog(),
    });

    const stripped = stripUnverified('I ran `rm -rf /` and then `ls -la`.', verification.issues);

    expect(stripped).not.toContain('rm -rf /');
    expect(stripped).toContain('ls -la');
  });

  it('leaves a flagged number in place', () => {
    const verification = verifyReport({
      text: 'The directory had 999999 bytes.',
      events: simpleLog(),
    });

    const stripped = stripUnverified('The directory had 999999 bytes.', verification.issues);

    expect(stripped).toContain('999999');
  });
});

describe('extractCommands — finding the commands in a report', () => {
  it('finds a command in an inline span', () => {
    expect(extractCommands('I ran `npm test` here.')).toEqual(['npm test']);
  });

  it('finds commands in a fenced block', () => {
    const text = ['```bash', 'npm test', 'npm run build', '```'].join('\n');
    expect(extractCommands(text)).toEqual(['npm test', 'npm run build']);
  });

  it('ignores a single word in backticks, which is a name not a command', () => {
    expect(extractCommands('The `package.json` file.')).toEqual([]);
  });

  it('ignores comments in a fenced block', () => {
    const text = ['```bash', '# a comment', 'npm test', '```'].join('\n');
    expect(extractCommands(text)).toEqual(['npm test']);
  });
});

describe('extractOutputs — finding the quoted output in a report', () => {
  it('finds a multi-line block', () => {
    const text = ['```output', 'line one', 'line two', '```'].join('\n');
    expect(extractOutputs(text)).toHaveLength(1);
  });

  it('finds a single-line block that is marked as output', () => {
    const text = ['```output', 'just one line', '```'].join('\n');
    expect(extractOutputs(text)).toEqual(['just one line']);
  });

  it('ignores a bare fenced block, which is a command list', () => {
    const text = ['```bash', 'npm test', '```'].join('\n');
    expect(extractOutputs(text)).toHaveLength(0);
  });
});

describe('extractNumbers — finding the numbers in a report', () => {
  it('finds integers and decimals', () => {
    expect(extractNumbers('There were 12 files and 3.5 GB.')).toEqual(['12', '3.5']);
  });

  it('deduplicates', () => {
    expect(extractNumbers('1 then 1 then 2')).toEqual(['1', '2']);
  });
});
