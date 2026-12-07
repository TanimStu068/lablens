import { describe, expect, it } from 'vitest';
import { formatDuration, formatPercent, formatRelative, formatTime, truncate } from './format.js';

/** The formatting helpers' tests. */

/** Builds a timestamp offset from now. */
function at(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

describe('formatDuration', () => {
  it('shows milliseconds below a second', () => {
    expect(formatDuration(250)).toBe('250ms');
  });

  it('shows seconds with one decimal below ten seconds', () => {
    expect(formatDuration(1500)).toBe('1.5s');
  });

  it('rounds whole seconds', () => {
    expect(formatDuration(20_000)).toBe('20s');
  });

  it('shows minutes and seconds', () => {
    expect(formatDuration(90_000)).toBe('1m 30s');
  });

  it('shows whole minutes without the seconds', () => {
    expect(formatDuration(120_000)).toBe('2m');
  });

  it('shows hours', () => {
    expect(formatDuration(3_600_000)).toBe('1h');
  });

  it('shows a dash for a missing duration', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(undefined)).toBe('—');
  });
});

describe('formatPercent', () => {
  it('leaves a whole number whole', () => {
    expect(formatPercent(67)).toBe('67%');
  });

  it('keeps one decimal when it matters', () => {
    expect(formatPercent(66.66)).toBe('66.7%');
  });
});

describe('formatRelative', () => {
  it('says "just now" for something that just happened', () => {
    expect(formatRelative(at(0))).toBe('just now');
  });

  it('counts the minutes', () => {
    expect(formatRelative(at(-5 * 60_000))).toBe('5 minutes ago');
  });

  it('counts the hours', () => {
    expect(formatRelative(at(-3 * 3_600_000))).toBe('3 hours ago');
  });

  it('counts the days', () => {
    expect(formatRelative(at(-2 * 86_400_000))).toBe('2 days ago');
  });
});

describe('formatTime', () => {
  it('returns a dash for a missing timestamp', () => {
    expect(formatTime(null)).toBe('—');
  });

  it('returns a dash for an unparseable timestamp', () => {
    expect(formatTime('not a date')).toBe('—');
  });

  it('formats a valid timestamp', () => {
    expect(formatTime(at(0))).not.toBe('—');
  });
});

describe('truncate', () => {
  it('leaves a short string alone', () => {
    expect(truncate('short', 10)).toBe('short');
  });

  it('cuts a long string and adds an ellipsis', () => {
    const result = truncate('abcdefghij', 5);

    expect(result).toHaveLength(5);
    expect(result.endsWith('…')).toBe(true);
  });
});
