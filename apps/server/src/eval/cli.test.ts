import { describe, expect, it } from 'vitest';
import { parseFlags } from './cli.js';

/**
 * The evaluation command's flag parsing.
 *
 * The command is usually invoked through a package manager, which forwards a
 * literal `--` separator. That separator must be ignored rather than treated
 * as an unknown flag, or `pnpm --filter @lablens/server eval -- --output x`
 * fails before it starts.
 */

describe('parseFlags', () => {
  it('reads the output path', () => {
    expect(parseFlags(['--output', 'results.md']).output).toBe('results.md');
  });

  it('reads the boolean flags', () => {
    expect(parseFlags(['--stdout']).stdout).toBe(true);
    expect(parseFlags(['--judge']).judge).toBe(true);
    expect(parseFlags(['--no-ai']).noAi).toBe(true);
  });

  it('ignores a bare separator', () => {
    const flags = parseFlags(['--', '--output', 'results.md']);

    expect(flags.output).toBe('results.md');
    expect(flags.stdout).toBe(false);
  });

  it('rejects a flag it does not know', () => {
    expect(() => parseFlags(['--nonsense'])).toThrow(/Unknown flag/);
  });
});
